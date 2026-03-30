import json
import asyncio
import os
import logging
import time
import uuid
import sys
import threading
from http.server import HTTPServer, BaseHTTPRequestHandler
from socketserver import ThreadingMixIn
from openai import OpenAI
from qdrant_client import QdrantClient
from sentence_transformers import SentenceTransformer
from web_automation import (
    get_background_automation,
    get_foreground_automation,
    FrontendWSManager,
    set_foreground_ws_manager,
)
from typing import Optional, List, Tuple
from log_utils import configure_logger, log_if_enabled
from memory import QUERY_MEMORY, URL_MEMORY, INFO_MEMORY
from context.message_types import Message
from context.session_store import SessionStore
from context.context_pipeline import ContextPipeline
from context.prompt_assembly import to_openai_messages
from context.token_budget import resolve_context_window
from memory.backend_router import MemoryBackendRouter
from memory.rag_service import RagService
from memory.memory_flush import flush_turn_to_memory

try:
    import websockets
    HAS_WEBSOCKETS = True
except Exception:
    websockets = None
    HAS_WEBSOCKETS = False

# 阿里云 DashScope API Key - 请替换为你的实际 API Key
DASHSCOPE_API_KEY = ""

client = OpenAI(
    api_key=DASHSCOPE_API_KEY,
    base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
)

# 本地 Embedding 模型（与初始化脚本一致，all-MiniLM-L6-v2，输出 384 维）
_embedding_model: SentenceTransformer | None = None
_embedding_model_lock = threading.Lock()


def _get_embedding_model() -> SentenceTransformer:
    """惰性创建一个只用于相似度检索的本地 Embedding 模型。"""
    global _embedding_model
    if _embedding_model is not None:
        return _embedding_model
    with _embedding_model_lock:
        if _embedding_model is None:
            _embedding_model = SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2")
    return _embedding_model


_qdrant_search_client = QdrantClient(
    url="",
    api_key="",
)


def _search_long_term_userdata(query: str, top_k: int = 5):
    """在 long-termuserdata 集合中做相似度查询，返回 [{"text": str, "score": float}, ...]。

    注意：这里只做查询和日志用途，不改变对话提示词。
    """
    query = (query or "").strip()
    if not query:
        return []

    try:
        model = _get_embedding_model()
    except Exception as exc:
        _log(QQQ2, logging.ERROR, "[chat] embedding_model_error=%s", str(exc))
        return []

    try:
        # all-MiniLM-L6-v2 的输出是 384 维向量，与 Qdrant 中的集合配置一致
        vector = model.encode(query, convert_to_numpy=True).tolist()
    except Exception as exc:
        _log(QQQ2, logging.ERROR, "[chat] embedding_error=%s", str(exc))
        return []

    try:
        response = _qdrant_search_client.query_points(
            collection_name="long-termuserdata",
            query=vector,
            limit=top_k,
        )
        # 新版 qdrant-client 返回 QueryResponse，点的列表在 .points 或 .result
        search_result = getattr(response, "points", None) or getattr(response, "result", []) or []
    except Exception as exc:
        _log(QQQ2, logging.ERROR, "[chat] qdrant_search_error=%s", str(exc))
        return []

    items = []
    for point in search_result:
        payload = getattr(point, "payload", None) or {}
        text = payload.get("text")
        if not isinstance(text, str) or not text.strip():
            continue
        # 相似度分数：Qdrant 使用 COSINE 时 score 为相似度，越高越相似
        score = getattr(point, "score", None)
        if score is not None and hasattr(score, "__float__"):
            score = float(score)
        else:
            score = None
        items.append({"text": text.strip(), "score": score})
    return items

_LOG_MAX_CHARS = int(os.getenv("PY_LOG_MAX_CHARS", "0") or "0")

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

logger = configure_logger("pagepilot.py")


def _truncate(text: str, max_chars: int) -> str:
    if not isinstance(text, str):
        return repr(text)
    if max_chars and max_chars > 0 and len(text) > max_chars:
        return text[:max_chars] + f"...<truncated {len(text) - max_chars} chars>"
    return text


def _safe_json(obj) -> str:
    try:
        return json.dumps(obj, ensure_ascii=False, default=str)
    except Exception:
        return repr(obj)


def _log(tag: str, level: int, fmt: str, *args):
    log_if_enabled(logger, level, f"[{tag}] {fmt}", *args)


QQQ1 = "QQQ1"
QQQ2 = "QQQ2"
QQQ3 = "QQQ3"
QQQ4 = "QQQ4"
QQQ5 = "QQQ5"
QQQ6 = "QQQ6"
QQQ7 = "QQQ7"
QQQ8 = "QQQ8"
QQQ9 = "QQQ9"


_bg_loop = None
_bg_loop_lock = threading.Lock()
_frontend_ws_manager = FrontendWSManager() if HAS_WEBSOCKETS else None
MAX_CONCURRENT_REQUESTS = 2

# 初始化前台WebSocket管理器
if _frontend_ws_manager:
    set_foreground_ws_manager(_frontend_ws_manager)
_ws_server_started = False
stop_flag = False
_SESSION_STORE = SessionStore()
_CONTEXT_PIPELINE = ContextPipeline(keep_user_turns=20)
_MEMORY_ROUTER = MemoryBackendRouter()
_RAG_SERVICE = RagService(_MEMORY_ROUTER)


class LimitedThreadingHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True

    def __init__(self, server_address, RequestHandlerClass):
        super().__init__(server_address, RequestHandlerClass)
        self._semaphore = threading.Semaphore(MAX_CONCURRENT_REQUESTS)

    def process_request(self, request, client_address):
        self._semaphore.acquire()
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            self.finish_request(request, client_address)
            self.shutdown_request(request)
        except Exception:
            self.handle_error(request, client_address)
            self.shutdown_request(request)
        finally:
            self._semaphore.release()


async def _frontend_ws_handler(websocket, path=None):
    """
    前台WebSocket连接处理器
    兼容新旧版本的websockets库（新版本不传递path参数）
    """
    manager = _frontend_ws_manager
    if manager is None:
        logger.warning("前台WebSocket管理器未初始化，拒绝连接")
        return
    try:
        await manager.set_connection(websocket)
        logger.info("前台WebSocket客户端已连接")
        async for message in websocket:
            await manager.handle_message(message)
    except Exception as e:
        logger.error(f"WebSocket连接错误: {e}")
    finally:
        await manager.clear_connection(websocket)
        logger.info("前台WebSocket客户端已断开")


async def _start_ws_server():
    global _ws_server_started
    if not HAS_WEBSOCKETS:
        logger.warning("websockets模块未安装，前台WebSocket功能不可用")
        return
    if _ws_server_started:
        return
    _ws_server_started = True
    host = os.getenv("PAGEPILOT_WS_HOST", "127.0.0.1")
    port = int(os.getenv("PAGEPILOT_WS_PORT", "8765") or "8765")
    try:
        server = await websockets.serve(_frontend_ws_handler, host, port, ping_interval=20, ping_timeout=20)
        logger.info(f"前台WebSocket服务器已启动: ws://{host}:{port}")
        await server.wait_closed()
    except Exception as e:
        logger.error(f"启动WebSocket服务器失败: {e}")
        _ws_server_started = False


def _ensure_bg_loop():
    global _bg_loop
    if _bg_loop is not None:
        return _bg_loop

    def _run(loop: asyncio.AbstractEventLoop):
        asyncio.set_event_loop(loop)
        if HAS_WEBSOCKETS:
            loop.create_task(_start_ws_server())
        loop.run_forever()

    with _bg_loop_lock:
        if _bg_loop is None:
            loop = asyncio.new_event_loop()
            t = threading.Thread(target=_run, args=(loop,), daemon=True)
            t.start()
            _bg_loop = loop
    return _bg_loop


class ChatHandler(BaseHTTPRequestHandler):
    def _set_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")

    def do_OPTIONS(self):
        self.send_response(200)
        self._set_cors_headers()
        self.end_headers()

    def do_POST(self):
        request_id = uuid.uuid4().hex[:8]
        if self.path == "/summarize":
            self._handle_summarize(request_id)
            return
        elif self.path == "/decide":
            self._handle_decide(request_id)
            return
        elif self.path == "/web-action":
            self._handle_web_action(request_id)
            return
        elif self.path == "/stop":
            self._handle_stop()
            return
        elif self.path != "/chat":
            self.send_response(404)
            self._set_cors_headers()
            self.end_headers()
            return

        content_length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(content_length) if content_length > 0 else b""

        try:
            body = json.loads(raw_body.decode("utf-8") or "{}")
        except Exception:
            self.send_response(400)
            self._set_cors_headers()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "invalid_json"}).encode("utf-8"))
            return

        user_message = body.get("message") or ""
        session_key = str(body.get("sessionKey") or body.get("session_id") or body.get("conversationId") or request_id)

        if not isinstance(user_message, str) or not user_message.strip():
            self.send_response(400)
            self._set_cors_headers()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "empty_message"}).encode("utf-8"))
            return

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self._set_cors_headers()
        self.end_headers()

        _log(QQQ1, logging.INFO, "[chat:%s] user_message=%s", request_id, _truncate(user_message, _LOG_MAX_CHARS))
        self._stream_chat_reply(request_id, session_key, user_message)

    def _handle_decide(self, request_id: str):
        content_length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(content_length) if content_length > 0 else b""

        try:
            body = json.loads(raw_body.decode("utf-8") or "{}")
        except Exception:
            self.send_response(400)
            self._set_cors_headers()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "invalid_json"}).encode("utf-8"))
            return

        user_message = body.get("message") or ""
        session_key = str(body.get("sessionKey") or body.get("session_id") or body.get("conversationId") or request_id)
        original_user_message = user_message
        tab_id = body.get("tabId")
        tab_url = body.get("tabUrl") or body.get("tabURL") or body.get("url")
        mode = body.get("mode")

        if not isinstance(user_message, str) or not user_message.strip():
            self.send_response(400)
            self._set_cors_headers()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "empty_message"}).encode("utf-8"))
            return

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self._set_cors_headers()
        self.end_headers()

        try:
            decision = self._decide_action(request_id, user_message)
            action = decision.get("action") or "LLM_ONLY"

            web_plan = decision.get("web_plan") or {}
            planner_message = None
            try:
                summary_text = None
                summary_value = web_plan.get("Summary")
                if isinstance(summary_value, str):
                    s = summary_value.strip()
                    if s:
                        summary_text = s
                elif isinstance(summary_value, list) and summary_value:
                    first = summary_value[0]
                    if isinstance(first, str):
                        s = first.strip()
                        if s:
                            summary_text = s

                preferred_sites_values = web_plan.get("preferred_sites") or []
                preferred_sites_list: List[str] = []
                if isinstance(preferred_sites_values, str):
                    ps = preferred_sites_values.strip()
                    if ps:
                        preferred_sites_list.append(ps)
                elif isinstance(preferred_sites_values, list):
                    for site in preferred_sites_values:
                        if isinstance(site, str):
                            ps = site.strip()
                            if ps:
                                preferred_sites_list.append(ps)

                if summary_text:
                    planner_message = summary_text

                if preferred_sites_list:
                    URL_MEMORY.clear(request_id)
                    for site in preferred_sites_list:
                        URL_MEMORY.append(request_id, site)
            except Exception:
                planner_message = None
                URL_MEMORY.clear(request_id)

            if not planner_message:
                planner_message = user_message

            if action == "LLM_PLUS_WEB":
                effective_mode = mode or ("foreground" if tab_id is not None else "background")
                try:
                    loop = _ensure_bg_loop()
                    if effective_mode == "foreground":
                        future = asyncio.run_coroutine_threadsafe(
                            self._process_foreground_action(
                                request_id, original_user_message, tab_id, tab_url, planner_message
                            ),
                            loop,
                        )
                    else:
                        future = asyncio.run_coroutine_threadsafe(
                            self._process_background_action(request_id, original_user_message, planner_message),
                            loop,
                        )
                    future.result()
                except Exception as exc:
                    error_text = str(exc)
                    _log(QQQ8, logging.ERROR, "[decide:%s] web_action_error=%s", request_id, error_text)
                    self._send_sse_event("error", {"message": error_text})
                    self._send_sse_event("done", {})
                return

            self._stream_chat_reply(request_id, session_key, user_message)
        except Exception as exc:
            error_text = str(exc)
            _log(QQQ8, logging.ERROR, "[decide:%s] error=%s", request_id, error_text)
            self._send_sse_event("error", {"message": error_text})
            self._send_sse_event("done", {})

    def _decide_action(self, request_id: str, user_message: str) -> dict:
        system_prompt = """You are a routing layer for a desktop AI browser assistant.

Given the user's message, decide whether the assistant should:
- LLM_ONLY: answer directly without browsing or opening web pages.
- LLM_PLUS_WEB: browse/open web pages (web automation) to retrieve or verify information before answering.

Choose LLM_PLUS_WEB only when the answer depends on external up-to-date facts, requires verification/citations/links, needs reading a specific URL/page, or requires interacting with a website (e.g., clicking, filling forms, navigating).
Field definitions:
- confidence: A number between 0 and 1 indicating confidence in the decision.
- reasons: Short, clear reasons explaining why this action was chosen.
- web_plan.Summary: summarize in one sentence what information should get from the website, do not add any meaning that user did not express.
- preferred_sites: Only recommended website URLs,Determine whether information needs to be retrieved from multiple websites based on the user's request; if not, output only the most one reliable URL.
Return STRICT JSON only, with this schema:
{
  "action": "LLM_ONLY" | "LLM_PLUS_WEB",
  "confidence": number,
  "reasons": string[],
  "web_plan": {
    "Summary": string[],
    "preferred_sites": string[],
  }
}

Do not include any extra text outside JSON."""
        _log(QQQ1, logging.INFO, "[decide:%s] user_message=%s", request_id, _truncate(user_message, _LOG_MAX_CHARS))
        _log(
            QQQ1,
            logging.INFO,
            "[decide:%s] llm_request=%s",
            request_id,
            _safe_json(
                {
                    "model": "qwen3-max-preview",
                    "stream": True,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_message},
                    ],
                }
            ),
        )
        start = time.time()
        completion = client.chat.completions.create(
            model="qwen3-max-preview",
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_message},
            ],
            stream=False,
        )
        _log(QQQ1, logging.INFO, "[decide:%s] llm_latency_ms=%d", request_id, int((time.time() - start) * 1000))
        content = (completion.choices[0].message.content or "").strip()
        _log(QQQ1, logging.INFO, "[decide:%s] llm_raw=%s", request_id, _truncate(content, _LOG_MAX_CHARS))
        decision = self._parse_json_object(content) or {
            "action": "LLM_ONLY",
            "confidence": 0.0,
            "reasons": ["parse_failed"],
            "clarifying_question": "",
            "web_plan": {
                "queries": [],
                "preferred_sites": [],
                "target_urls": [],
                "max_results": 5,
            },
        }
        try:
            web_plan = decision.get("web_plan") or {}
            queries = web_plan.get("queries") or []
            if queries:
                QUERY_MEMORY.append(request_id, list(queries))
        except Exception:
            pass
        _log(QQQ1, logging.INFO, "[decide:%s] parsed_decision=%s", request_id, _safe_json(decision))
        return decision

    def _handle_summarize(self, request_id: str):
        content_length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(content_length) if content_length > 0 else b""

        try:
            body = json.loads(raw_body.decode("utf-8") or "{}")
        except Exception:
            self.send_response(400)
            self._set_cors_headers()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "invalid_json"}).encode("utf-8"))
            return

        page_content = body.get("content") or ""
        title = body.get("title", "")
        subtitle = body.get("subtitle", "")

        if not isinstance(page_content, str) or not page_content.strip():
            self.send_response(400)
            self._set_cors_headers()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "empty_content"}).encode("utf-8"))
            return

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self._set_cors_headers()
        self.end_headers()

        _log(
            QQQ1,
            logging.INFO,
            "[summarize:%s] title=%s subtitle=%s content_len=%d",
            request_id,
            _truncate(title, 300),
            _truncate(subtitle, 300),
            len(page_content or ""),
        )
        self._stream_summary(request_id, page_content, title, subtitle)

    def _handle_stop(self):
        global stop_flag
        stop_flag = True
        self.send_response(200)
        self._set_cors_headers()
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"success": True}).encode("utf-8"))

    def _send_sse_event(self, event_type: str, data: dict):
        """发送 SSE 事件"""
        event_data = {"type": event_type, **data}
        event_str = f"data: {json.dumps(event_data, ensure_ascii=False)}\n\n"
        try:
            self.wfile.write(event_str.encode("utf-8"))
            self.wfile.flush()
        except Exception as e:
            log_if_enabled(logger, logging.ERROR, "Error sending SSE event: %s", e)

    def _parse_json_object(self, text: str):
        """解析 JSON 文本，返回字典、列表或 None"""
        if not isinstance(text, str) or not text.strip():
            return None
        
        last_error = None
        
        try:
            return json.loads(text)
        except json.JSONDecodeError as e:
            last_error = e
        except Exception as e:
            last_error = e
        
        try:
            import re
            # 尝试匹配 JSON 对象或数组
            match = re.search(r"(\[[\s\S]*\]|\{[\s\S]*\})", text)
            if not match:
                return None
            matched_text = match.group(0)
            # 对匹配到的文本也进行修复
            return json.loads(matched_text)
        except json.JSONDecodeError as e:
            last_error = e
        except Exception as e:
            last_error = e
        
        # 如果所有尝试都失败，返回 None（调用者会记录错误）
        return None

    def _extract_json_from_text(self, text: str):
        """从文本中提取所有 JSON 对象/数组，返回第一个有效的"""
        if not isinstance(text, str) or not text.strip():
            return None
        
        # 使用栈来匹配完整的 JSON 对象或数组
        def find_json_structures(text, start_char, end_char):
            """查找完整的 JSON 结构（对象或数组）"""
            structures = []
            i = 0
            while i < len(text):
                if text[i] == start_char:
                    # 找到开始字符，使用栈来匹配
                    stack = []
                    start_pos = i
                    j = i
                    in_string = False
                    escape_next = False
                    while j < len(text):
                        if escape_next:
                            escape_next = False
                            j += 1
                            continue
                        
                        if text[j] == '\\':
                            escape_next = True
                            j += 1
                            continue
                        
                        if text[j] == '"' and not escape_next:
                            in_string = not in_string
                            j += 1
                            continue
                        
                        if not in_string:
                            if text[j] == start_char:
                                stack.append(j)
                            elif text[j] == end_char:
                                if stack:
                                    stack.pop()
                                    if not stack:
                                        # 找到完整的结构
                                        matched_text = text[start_pos:j+1]
                                        structures.append((start_pos, matched_text))
                                        i = j + 1
                                        break
                        j += 1
                    else:
                        i += 1
                        continue
                else:
                    i += 1
            return structures
        
        # 查找所有 JSON 对象 { ... }
        objects = find_json_structures(text, '{', '}')
        # 查找所有 JSON 数组 [ ... ]
        arrays = find_json_structures(text, '[', ']')
        
        # 合并所有找到的结构，按位置排序
        all_structures = [(pos, content) for pos, content in objects + arrays]
        all_structures.sort(key=lambda x: x[0])
        
        # 按顺序尝试解析每个匹配项
        for pos, matched_text in all_structures:
            try:
                parsed = json.loads(matched_text)
                return parsed
            except (json.JSONDecodeError, ValueError):
                continue
        
        return None

    def _extract_actions_from_plan(self, plan) -> List[dict]:
        """从 plan 中提取 actions，支持 plan 是列表或字典的情况"""
        if isinstance(plan, list):
            # plan 直接是 actions 列表
            return plan
        elif isinstance(plan, dict):
            # plan 是字典，包含 actions 字段
            return plan.get("actions", [])
        else:
            return []

    def _stream_chat_reply(self, request_id: str, session_key: str, user_message: str):
        global stop_flag
        stop_flag = False
        system_prompt = "You are a helpful assistant inside a desktop AI browser."
        session_id = _SESSION_STORE.ensure_session(session_key)
        _SESSION_STORE.append_message(session_key, Message(role="user", content=user_message))
        history = _SESSION_STORE.read_messages(session_key)
        rag_block = _RAG_SERVICE.as_context_block(user_message, top_k=4)
        if rag_block:
            system_prompt = f"{system_prompt}\n\n{rag_block}"
        pipeline = _CONTEXT_PIPELINE.assemble(
            session_id=session_id,
            messages=history,
            system_prompt=system_prompt,
            token_budget=resolve_context_window(),
        )
        if pipeline.compaction.compacted:
            _SESSION_STORE.append_compaction_marker(session_key, pipeline.compaction.summary)

        # 对当前用户输入做一次长期用户画像的相似度检索，仅记录在日志中，不改变对话逻辑；无论结果如何都打印一条 log
        long_term_result = []
        try:
            long_term_result = _search_long_term_userdata(user_message, top_k=5)
            if long_term_result is None:
                long_term_result = []
        except Exception as exc:
            long_term_result = {"error": str(exc)}
        _log(
            QQQ2,
            logging.INFO,
            "[chat:%s] long_term_search_results=%s",
            request_id,
            _safe_json(long_term_result),
        )

        _log(
            QQQ2,
            logging.INFO,
            "[chat:%s] llm_request=%s",
            request_id,
            _safe_json(
                {
                    "model": "qwen3-max-preview",
                    "stream": True,
                    "messages": to_openai_messages(pipeline.context.messages, system_prompt=system_prompt),
                }
            ),
        )
        _log(QQQ2, logging.DEBUG, "[chat:%s] system_prompt=%s", request_id, _truncate(system_prompt, _LOG_MAX_CHARS))
        try:
            start = time.time()
            completion = client.chat.completions.create(
                model="qwen3-max-preview",
                messages=to_openai_messages(pipeline.context.messages, system_prompt=system_prompt),
                stream=True,
            )

            full_reply = ""
            for chunk in completion:
                if stop_flag:
                    break
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = getattr(choice, "delta", None)
                if delta and getattr(delta, "content", None):
                    content = delta.content
                    full_reply += content
                    self._send_sse_event("replying", {"content": content})
                if getattr(choice, "finish_reason", None) is not None:
                    break
            _log(QQQ2, logging.INFO, "[chat:%s] llm_full=%s", request_id, _truncate(full_reply, _LOG_MAX_CHARS))
            if full_reply.strip():
                _SESSION_STORE.append_message(session_key, Message(role="assistant", content=full_reply))
                flush_turn_to_memory(
                    _MEMORY_ROUTER,
                    session_key=session_key,
                    turn_messages=[
                        Message(role="user", content=user_message),
                        Message(role="assistant", content=full_reply),
                    ],
                )
        except Exception as exc:
            _log(QQQ2, logging.ERROR, "[chat:%s] error=%s", request_id, str(exc))
            self._send_sse_event("error", {"message": str(exc)})
        finally:
            self._send_sse_event("done", {})

    def _stream_summary(self, request_id: str, page_content: str, title: str, subtitle: str):
        global stop_flag
        stop_flag = False
        system_prompt = "You are a helpful assistant that summarizes web articles."
        prompt = f"""Please provide a concise and comprehensive summary of the following article content. Include the main points, key ideas, and important details.

Title: {title}
Subtitle: {subtitle}

{page_content}

Please summarize this content, highlighting the most important information."""

        try:
            _log(
                QQQ3,
                logging.INFO,
                "[summarize:%s] llm_request=%s",
                request_id,
                _safe_json(
                    {
                        "model": "qwen3-max-preview",
                        "stream": True,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": prompt},
                        ],
                    }
                ),
            )
            _log(QQQ3, logging.DEBUG, "[summarize:%s] system_prompt=%s", request_id, _truncate(system_prompt, _LOG_MAX_CHARS))
            _log(QQQ3, logging.INFO, "[summarize:%s] user_prompt=%s", request_id, _truncate(prompt, _LOG_MAX_CHARS))
            start = time.time()
            completion = client.chat.completions.create(
                model="qwen3-max-preview",
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": prompt},
                ],
                stream=True,
            )
            full_reply = ""
            for chunk in completion:
                if stop_flag:
                    break
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = getattr(choice, "delta", None)
                if delta and getattr(delta, "content", None):
                    content = delta.content
                    full_reply += content
                    self._send_sse_event("replying", {"content": content})
                if getattr(choice, "finish_reason", None) is not None:
                    break
            _log(QQQ3, logging.INFO, "[summarize:%s] llm_latency_ms=%d", request_id, int((time.time() - start) * 1000))
            _log(QQQ3, logging.INFO, "[summarize:%s] llm_full=%s", request_id, _truncate(full_reply, _LOG_MAX_CHARS))
        except Exception as exc:
            _log(QQQ3, logging.ERROR, "[summarize:%s] error=%s", request_id, str(exc))
            self._send_sse_event("error", {"message": str(exc)})
        finally:
            self._send_sse_event("done", {})

    def _handle_web_action(self, request_id: str):
        """处理网页操作请求（SSE 流式响应）"""
        content_length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(content_length) if content_length > 0 else b""

        try:
            body = json.loads(raw_body.decode("utf-8") or "{}")
        except Exception:
            self.send_response(400)
            self._set_cors_headers()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "invalid_json"}).encode("utf-8"))
            return

        user_message = body.get("message") or ""
        tab_id = body.get("tabId")
        tab_url = body.get("tabUrl") or body.get("tabURL") or body.get("url")
        mode = body.get("mode", "foreground")  # "foreground" or "background"

        if not isinstance(user_message, str) or not user_message.strip():
            self.send_response(400)
            self._set_cors_headers()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "empty_message"}).encode("utf-8"))
            return

        # 设置 SSE 响应头
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self._set_cors_headers()
        self.end_headers()

        try:
            _log(QQQ9, logging.INFO, "[web-action:%s] user_message=%s", request_id, _truncate(user_message, _LOG_MAX_CHARS))
            _log(
                QQQ9,
                logging.INFO,
                "[web-action:%s] context mode=%s tabId=%s tabUrl=%s",
                request_id,
                mode,
                tab_id,
                _truncate(str(tab_url or ""), 500),
            )
            loop = _ensure_bg_loop()
            if mode == "foreground":
                future = asyncio.run_coroutine_threadsafe(
                    self._process_foreground_action(request_id, user_message, tab_id, tab_url, None),
                    loop,
                )
            else:
                future = asyncio.run_coroutine_threadsafe(
                    self._process_background_action(request_id, user_message, None),
                    loop,
                )
            future.result()
        except Exception as exc:
            error_text = str(exc)
            _log(QQQ8, logging.ERROR, "[web-action:%s] error=%s", request_id, error_text)
            self._send_sse_event("error", {"message": error_text})
            self._send_sse_event("done", {})

    async def _process_foreground_action(
        self,
        request_id: str,
        user_message: str,
        tab_id: Optional[int],
        tab_url: Optional[str],
        planner_message: Optional[str] = None,
    ):
        """处理前台操作的异步流程（完全独立）"""
        global stop_flag
        stop_flag = False
        def log_callback(level: int, fmt: str, *args):
            """
            精简前台日志回调：
            - 仅写入后端日志，不再通过 SSE 向前端发送任意文本/状态信息
            - 避免在对话框中出现多余的日志内容或 LLM 文本
            """
            try:
                message = fmt % args if args else fmt
            except Exception:
                message = fmt
            _log(QQQ9, level, "%s", message)
        
        # 检查WebSocket管理器是否存在
        if _frontend_ws_manager is None:
            error_msg = "前台WebSocket管理器未初始化（websockets模块可能未安装）"
            _log(QQQ9, logging.ERROR, "[foreground:%s] %s", request_id, error_msg)
            self._send_sse_event("error", {"message": error_msg})
            self._send_sse_event("done", {})
            return
        
        # 检查WebSocket连接状态
        if not _frontend_ws_manager.is_connected():
            error_msg = "前台WebSocket未连接，请确保Electron应用已启动并连接到WebSocket服务器"
            _log(QQQ9, logging.ERROR, "[foreground:%s] %s", request_id, error_msg)
            self._send_sse_event("error", {"message": error_msg})
            self._send_sse_event("done", {})
            return
        
        foreground_automation = get_foreground_automation(log_callback)
        if foreground_automation is None:
            error_msg = "无法创建前台自动化实例"
            _log(QQQ9, logging.ERROR, "[foreground:%s] %s", request_id, error_msg)
            self._send_sse_event("error", {"message": error_msg})
            self._send_sse_event("done", {})
            return
        max_iterations = 5
        original_user_message = user_message
        urls = URL_MEMORY.get(request_id)
        if urls:
            INFO_MEMORY.clear(request_id)
            current_tab_url = tab_url
            for current_url in urls:
                iteration = 0
                last_extract_result = None
                while iteration < max_iterations:
                    iteration += 1
                    # 不再向前端发送 “Planning actions for ...” 消息，仅在后端记录日志
                    base_message = planner_message if (planner_message and iteration == 1) else user_message
                    planning_message = f"{base_message} through this URL: {current_url},output a plan to obtain the information."
                    
                    # 在第一次迭代时，先导航到URL并截屏
                    screenshot = None
                    if iteration == 1:
                        navigate_success = False
                        for retry in range(3):  # 最多重试2次（总共3次尝试）
                            navigate_action = [{"type": "navigate", "url": current_url}]
                            # 向前端发送一条“正在执行 navigate current_url”的消息
                            self._send_sse_event(
                                "executing",
                                {
                                    "message": f"Navigating to {current_url}...",
                                    "url": current_url,
                                },
                            )
                            actions_failed, failed_action, failed_error, current_tab_url = await foreground_automation.execute_actions(
                                request_id, navigate_action, tab_id, current_tab_url
                            )
                            if not actions_failed:
                                navigate_success = True
                                screenshot = await foreground_automation.get_screenshot(request_id, tab_id, current_tab_url)
                                # 将本次截图发送给前端用于对话框中展示
                                if screenshot:
                                    self._send_sse_event(
                                        "screenshot",
                                        {
                                            "image": screenshot,
                                            "url": current_tab_url or current_url,
                                        },
                                    )
                                break
                        
                        if not navigate_success:
                            # 导航失败，跳过当前URL，继续下一个
                            continue
                    
                    plan_result = await self._plan_action(request_id, planning_message, iteration == 1, screenshot)
                    if not plan_result.get("success"):
                        # 规划失败时仅发送错误，不包含 “Planning actions ...” 提示
                        break
                    plan = plan_result.get("plan", {})
                    actions = self._extract_actions_from_plan(plan)
                    _log(QQQ9, logging.INFO, "[foreground:%s] plan=%s", request_id, _safe_json(plan))
                    if not actions:
                        # 不发送 “Planning actions ...” 相关提示
                        break

                    replan_attempts = 0
                    json_plan_steps = 0
                    while True:
                        # 不再向前端发送 “Executing actions...” 消息
                        actions_failed, failed_action, failed_error, current_tab_url = await foreground_automation.execute_actions(
                            request_id, actions, tab_id, current_tab_url
                        )
                        if actions_failed and failed_error:
                            self._send_sse_event(
                                "error",
                                {
                                    "message": f"Action failed: {failed_error}",
                                    "url": current_url,
                                },
                            )
                        if actions_failed and isinstance(failed_action, dict) and failed_action.get("type") == "navigate":
                            current_tab_url = tab_url
                        if actions_failed and failed_action is not None:
                            _log(
                                QQQ9,
                                logging.ERROR,
                                "[foreground:%s] actions aborted at type=%s error=%s",
                                request_id,
                                failed_action.get("type"),
                                failed_error,
                            )
                        # 统一只保留 “Analyzing page...” 提示
                        self._send_sse_event("recognizing", {"message": "Analyzing page...", "url": current_url})

                        screenshot = await foreground_automation.get_screenshot(request_id, tab_id, current_tab_url)
                        # 将分析阶段的截图也发送给前端
                        if screenshot:
                            self._send_sse_event(
                                "screenshot",
                                {
                                    "image": screenshot,
                                    "url": current_tab_url or current_url,
                                },
                            )
                        if not actions_failed:
                            extract_result = await self._extract_page_info(
                                request_id, original_user_message, screenshot, current_tab_url
                            )
                            extracted_info = ""
                            if isinstance(extract_result, dict):
                                extracted_info = extract_result.get("extracted_info", "")
                            # 尝试从输出中提取 JSON 格式的数据
                            plan_from_extract = self._extract_json_from_text(extracted_info)
                            if plan_from_extract:
                                # 如果找到 JSON，按照 JSON 数据的指令去操作网页
                                actions_from_extract = self._extract_actions_from_plan(plan_from_extract)
                                if actions_from_extract:
                                    json_plan_steps += 1
                                    if json_plan_steps > max_iterations:
                                        last_extract_result = extract_result
                                        break
                                    actions = actions_from_extract
                                    continue
                            # 如果是纯文本，继续之前的循环不改变
                            last_extract_result = extract_result
                            break

                        detail_parts = []
                        if isinstance(failed_action, dict):
                            t = failed_action.get("type")
                            if isinstance(t, str) and t:
                                detail_parts.append(f"failed action type: {t}")
                        if isinstance(failed_error, str) and failed_error:
                            detail_parts.append(f"error: {failed_error}")
                        details = "; ".join(detail_parts)

                        if replan_attempts >= max_iterations:
                            break
                        replan_attempts += 1

                        replan_result = await self._replan_action(
                            request_id,
                            original_user_message,
                            current_url,
                            details,
                            screenshot,
                        )
                        if not replan_result.get("success"):
                            continue
                        plan = replan_result.get("plan", {})
                        actions = self._extract_actions_from_plan(plan)
                        _log(QQQ9, logging.INFO, "[foreground:%s] replan=%s", request_id, _safe_json(plan))
                        if not actions:
                            break

                    break
                if last_extract_result is not None:
                    info_text = ""
                    if isinstance(last_extract_result, dict):
                        info_text = last_extract_result.get("extracted_info", "")
                    if info_text and not self._parse_json_object(info_text):
                        INFO_MEMORY.append(
                            request_id,
                            {
                                "url": current_url,
                                "info": info_text,
                                "reasoning": last_extract_result.get("reasoning", ""),
                            },
                        )
            infos = INFO_MEMORY.get(request_id)
            parts = []
            for item in infos:
                url = ""
                info = ""
                if isinstance(item, dict):
                    url_value = item.get("url")
                    if isinstance(url_value, str):
                        url = url_value
                    info_value = item.get("info")
                    if isinstance(info_value, str):
                        info = info_value
                if info:
                    if url:
                        parts.append(f"URL: {url}\n{info}")
                    else:
                        parts.append(info)
            combined_text = "\n\n".join(parts)
            combined_extract = {"extracted_info": combined_text}
            # 不再发送 “Generating final answer from all sites...” 消息
            await self._generate_final_reply(request_id, original_user_message, combined_extract)
            URL_MEMORY.clear(request_id)
            INFO_MEMORY.clear(request_id)
            self._send_sse_event("done", {})
            return
        max_iterations = 5
        iteration = 0
        current_tab_url = tab_url
        while iteration < max_iterations:
            iteration += 1
            planning_message = planner_message if (planner_message and iteration == 1) else user_message
            plan_result = await self._plan_action(request_id, planning_message, iteration == 1, None)
            if not plan_result.get("success"):
                self._send_sse_event("error", {"message": plan_result.get("error", "Planning failed")})
                break
            plan = plan_result.get("plan", {})
            actions = self._extract_actions_from_plan(plan)
            _log(QQQ9, logging.INFO, "[foreground:%s] plan=%s", request_id, _safe_json(plan))
            if not actions:
                self._send_sse_event("replying", {"message": "Generating reply..."})
                await self._generate_direct_reply(request_id, user_message)
                break

            replan_attempts = 0
            while True:
                # 不再发送 “Executing actions...” 消息
                actions_failed, failed_action, failed_error, current_tab_url = await foreground_automation.execute_actions(
                    request_id, actions, tab_id, current_tab_url
                )
                if actions_failed and failed_error:
                    self._send_sse_event("error", {"message": f"Action failed: {failed_error}"})
                if actions_failed and failed_action is not None:
                    _log(
                        QQQ9,
                        logging.ERROR,
                        "[foreground:%s] actions aborted at type=%s error=%s",
                        request_id,
                        failed_action.get("type"),
                        failed_error,
                    )
                # 统一只保留 “Analyzing page...” 提示
                self._send_sse_event("recognizing", {"message": "Analyzing page..."})

                screenshot = await foreground_automation.get_screenshot(request_id, tab_id, current_tab_url)
                # 将截图发送给前端展示
                if screenshot:
                    self._send_sse_event(
                        "screenshot",
                        {
                            "image": screenshot,
                            "url": current_tab_url,
                        },
                    )
                if not actions_failed:
                    extract_result = await self._extract_page_info(
                        request_id, original_user_message, screenshot, current_tab_url
                    )
                    extracted_info = ""
                    if isinstance(extract_result, dict):
                        extracted_info = extract_result.get("extracted_info", "")
                    # 尝试从输出中提取 JSON 格式的数据
                    plan_from_extract = self._extract_json_from_text(extracted_info)
                    if plan_from_extract:
                        # 如果找到 JSON，按照 JSON 数据的指令去操作网页
                        actions_from_extract = self._extract_actions_from_plan(plan_from_extract)
                        if actions_from_extract:
                            actions = actions_from_extract
                            continue
                    # 如果是纯文本，继续之前的循环不改变（生成最终回复）
                    await self._generate_final_reply(request_id, original_user_message, extract_result)
                    break

                detail_parts = []
                if isinstance(failed_action, dict):
                    t = failed_action.get("type")
                    if isinstance(t, str) and t:
                        detail_parts.append(f"failed action type: {t}")
                if isinstance(failed_error, str) and failed_error:
                    detail_parts.append(f"error: {failed_error}")
                details = "; ".join(detail_parts)

                if replan_attempts >= max_iterations:
                    extract_result = await self._extract_page_info(
                        request_id, original_user_message, screenshot, current_tab_url
                    )
                    extracted_info = ""
                    if isinstance(extract_result, dict):
                        extracted_info = extract_result.get("extracted_info", "")
                    # 尝试从输出中提取 JSON 格式的数据
                    plan_from_extract = self._extract_json_from_text(extracted_info)
                    if plan_from_extract:
                        # 如果找到 JSON，按照 JSON 数据的指令去操作网页
                        actions_from_extract = self._extract_actions_from_plan(plan_from_extract)
                        if actions_from_extract:
                            actions = actions_from_extract
                            continue
                    # 如果是纯文本，继续之前的循环不改变（生成最终回复）
                    await self._generate_final_reply(request_id, original_user_message, extract_result)
                    break
                replan_attempts += 1

                replan_result = await self._replan_action(
                    request_id,
                    original_user_message,
                    current_tab_url,
                    details,
                    screenshot,
                )
                if not replan_result.get("success"):
                    continue
                plan = replan_result.get("plan", {})
                actions = self._extract_actions_from_plan(plan)
                _log(QQQ9, logging.INFO, "[foreground:%s] replan=%s", request_id, _safe_json(plan))
                if not actions:
                    extract_result = await self._extract_page_info(
                        request_id, original_user_message, screenshot, current_tab_url
                    )
                    extracted_info = ""
                    if isinstance(extract_result, dict):
                        extracted_info = extract_result.get("extracted_info", "")
                    # 尝试从输出中提取 JSON 格式的数据
                    plan_from_extract = self._extract_json_from_text(extracted_info)
                    if plan_from_extract:
                        # 如果找到 JSON，按照 JSON 数据的指令去操作网页
                        actions_from_extract = self._extract_actions_from_plan(plan_from_extract)
                        if actions_from_extract:
                            actions = actions_from_extract
                            continue
                    # 如果是纯文本，继续之前的循环不改变（生成最终回复）
                    self._send_sse_event("replying", {"message": "Generating reply..."})
                    await self._generate_final_reply(request_id, original_user_message, extract_result)
                    break

            break
        self._send_sse_event("done", {})

    async def _process_background_action(
        self,
        request_id: str,
        user_message: str,
        planner_message: Optional[str] = None,
    ):
        """处理后台操作的异步流程（完全独立）"""
        global stop_flag
        stop_flag = False
        automation = await get_background_automation()
        max_iterations = 5
        original_user_message = user_message
        urls = URL_MEMORY.get(request_id)
        if urls:
            INFO_MEMORY.clear(request_id)
            for current_url in urls:
                iteration = 0
                last_extract_result = None
                while iteration < max_iterations:
                    iteration += 1
                    base_message = planner_message if (planner_message and iteration == 1) else user_message
                    planning_message = f"{base_message} through this URL: {current_url},output a plan to obtain the information."
                    
                    # 在第一次迭代时，先导航到URL并截屏
                    screenshot = None
                    if iteration == 1:
                        navigate_success = False
                        for retry in range(3):  # 最多重试2次（总共3次尝试）
                            navigate_action = {"type": "navigate", "url": current_url}
                            # 向前端发送一条“正在执行 navigate current_url”的消息
                            self._send_sse_event(
                                "executing",
                                {
                                    "message": f"Navigating to {current_url}...",
                                    "url": current_url,
                                },
                            )
                            navigate_result = await automation.execute_action(navigate_action, "background")
                            if navigate_result.get("success"):
                                navigate_success = True
                                screenshot = await self._get_background_screenshot(request_id, automation)
                                # 将后台导航后的截图发送给前端
                                if screenshot:
                                    self._send_sse_event(
                                        "screenshot",
                                        {
                                            "image": screenshot,
                                            "url": current_url,
                                        },
                                    )
                                break
                        
                        if not navigate_success:
                            # 导航失败，跳过当前URL，继续下一个
                            continue
                    
                    plan_result = await self._plan_action(request_id, planning_message, iteration == 1, screenshot)
                    if not plan_result.get("success"):
                        break
                    plan = plan_result.get("plan", {})
                    actions = self._extract_actions_from_plan(plan)
                    _log(QQQ9, logging.INFO, "[background:%s] plan=%s", request_id, _safe_json(plan))
                    if not actions:
                        break

                    replan_attempts = 0
                    json_plan_steps = 0
                    while True:
                        # 不再发送 “Executing actions...” 消息
                        actions_failed, failed_action, failed_error = await self._execute_background_actions(
                            request_id, actions, automation
                        )
                        if actions_failed and failed_action is not None:
                            _log(
                                QQQ5,
                                logging.ERROR,
                                "[background:%s] actions aborted at type=%s error=%s",
                                request_id,
                                failed_action.get("type"),
                                failed_error,
                            )
                        # 统一只保留 “Analyzing page...” 提示
                        self._send_sse_event("recognizing", {"message": "Analyzing page...", "url": current_url})

                        screenshot = await self._get_background_screenshot(request_id, automation)
                        # 将分析阶段的后台截图发送给前端
                        if screenshot:
                            self._send_sse_event(
                                "screenshot",
                                {
                                    "image": screenshot,
                                    "url": current_url,
                                },
                            )
                        if not actions_failed:
                            extract_result = await self._extract_page_info(
                                request_id, original_user_message, screenshot, current_url
                            )
                            extracted_info = ""
                            if isinstance(extract_result, dict):
                                extracted_info = extract_result.get("extracted_info", "")
                            # 尝试从输出中提取 JSON 格式的数据
                            plan_from_extract = self._extract_json_from_text(extracted_info)
                            if plan_from_extract:
                                # 如果找到 JSON，按照 JSON 数据的指令去操作网页
                                actions_from_extract = self._extract_actions_from_plan(plan_from_extract)
                                if actions_from_extract:
                                    json_plan_steps += 1
                                    if json_plan_steps > max_iterations:
                                        last_extract_result = extract_result
                                        break
                                    self._send_sse_event(
                                        "planning",
                                        {
                                            "message": f"Planning actions for {current_url}...",
                                            "url": current_url,
                                        },
                                    )
                                    actions = actions_from_extract
                                    continue
                            # 如果是纯文本，继续之前的循环不改变
                            last_extract_result = extract_result
                            break

                        detail_parts = []
                        if isinstance(failed_action, dict):
                            t = failed_action.get("type")
                            if isinstance(t, str) and t:
                                detail_parts.append(f"failed action type: {t}")
                        if isinstance(failed_error, str) and failed_error:
                            detail_parts.append(f"error: {failed_error}")
                        details = "; ".join(detail_parts)

                        if replan_attempts >= max_iterations:
                            break
                        replan_attempts += 1

                        replan_result = await self._replan_action(
                            request_id,
                            original_user_message,
                            current_url,
                            details,
                            screenshot,
                        )
                        if not replan_result.get("success"):
                            continue
                        plan = replan_result.get("plan", {})
                        actions = self._extract_actions_from_plan(plan)
                        _log(QQQ9, logging.INFO, "[background:%s] replan=%s", request_id, _safe_json(plan))
                        if not actions:
                            break

                    break
                if last_extract_result is not None:
                    info_text = ""
                    if isinstance(last_extract_result, dict):
                        info_text = last_extract_result.get("extracted_info", "")
                    if info_text and not self._parse_json_object(info_text):
                        INFO_MEMORY.append(
                            request_id,
                            {
                                "url": current_url,
                                "info": info_text,
                                "reasoning": last_extract_result.get("reasoning", ""),
                            },
                        )
            infos = INFO_MEMORY.get(request_id)
            parts = []
            for item in infos:
                url = ""
                info = ""
                if isinstance(item, dict):
                    url_value = item.get("url")
                    if isinstance(url_value, str):
                        url = url_value
                    info_value = item.get("info")
                    if isinstance(info_value, str):
                        info = info_value
                if info:
                    if url:
                        parts.append(f"URL: {url}\n{info}")
                    else:
                        parts.append(info)
            combined_text = "\n\n".join(parts)
            combined_extract = {"extracted_info": combined_text}
            # 不再发送 “Generating final answer from all sites...” 消息
            await self._generate_final_reply(request_id, original_user_message, combined_extract)
            URL_MEMORY.clear(request_id)
            INFO_MEMORY.clear(request_id)
            self._send_sse_event("done", {})
            return
        iteration = 0
        while iteration < max_iterations:
            iteration += 1
            planning_message = planner_message if (planner_message and iteration == 1) else user_message
            plan_result = await self._plan_action(request_id, planning_message, iteration == 1, None)
            if not plan_result.get("success"):
                self._send_sse_event("error", {"message": plan_result.get("error", "Planning failed")})
                break
            plan = plan_result.get("plan", {})
            actions = self._extract_actions_from_plan(plan)
            _log(QQQ9, logging.INFO, "[background:%s] plan=%s", request_id, _safe_json(plan))
            if not actions:
                self._send_sse_event("replying", {"message": "Generating reply..."})
                await self._generate_direct_reply(request_id, user_message)
                break

            replan_attempts = 0
            while True:
                # 不再发送 “Executing actions...” 消息
                actions_failed, failed_action, failed_error = await self._execute_background_actions(
                    request_id, actions, automation
                )
                if actions_failed and failed_action is not None:
                    _log(
                        QQQ5,
                        logging.ERROR,
                        "[background:%s] actions aborted at type=%s error=%s",
                        request_id,
                        failed_action.get("type"),
                        failed_error,
                    )
                # 统一只保留 “Analyzing page...” 提示
                self._send_sse_event("recognizing", {"message": "Analyzing page..."})
                screenshot = await self._get_background_screenshot(request_id, automation)
                # 将截图发送给前端展示
                if screenshot:
                    self._send_sse_event(
                        "screenshot",
                        {
                            "image": screenshot,
                            "url": None,
                        },
                    )
                if not actions_failed:
                    extract_result = await self._extract_page_info(
                        request_id, original_user_message, screenshot, None
                    )
                    extracted_info = ""
                    if isinstance(extract_result, dict):
                        extracted_info = extract_result.get("extracted_info", "")
                    # 尝试从输出中提取 JSON 格式的数据
                    plan_from_extract = self._extract_json_from_text(extracted_info)
                    if plan_from_extract:
                        # 如果找到 JSON，按照 JSON 数据的指令去操作网页
                        actions_from_extract = self._extract_actions_from_plan(plan_from_extract)
                        if actions_from_extract:
                            actions = actions_from_extract
                            continue
                    # 如果是纯文本，继续之前的循环不改变（生成最终回复）
                    await self._generate_final_reply(request_id, original_user_message, extract_result)
                    break

                detail_parts = []
                if isinstance(failed_action, dict):
                    t = failed_action.get("type")
                    if isinstance(t, str) and t:
                        detail_parts.append(f"failed action type: {t}")
                if isinstance(failed_error, str) and failed_error:
                    detail_parts.append(f"error: {failed_error}")
                details = "; ".join(detail_parts)

                if replan_attempts >= max_iterations:
                    extract_result = await self._extract_page_info(
                        request_id, original_user_message, screenshot, None
                    )
                    extracted_info = ""
                    if isinstance(extract_result, dict):
                        extracted_info = extract_result.get("extracted_info", "")
                    # 尝试从输出中提取 JSON 格式的数据
                    plan_from_extract = self._extract_json_from_text(extracted_info)
                    if plan_from_extract:
                        # 如果找到 JSON，按照 JSON 数据的指令去操作网页
                        actions_from_extract = self._extract_actions_from_plan(plan_from_extract)
                        if actions_from_extract:
                            actions = actions_from_extract
                            continue
                    # 如果是纯文本，继续之前的循环不改变（生成最终回复）
                    await self._generate_final_reply(request_id, original_user_message, extract_result)
                    break
                replan_attempts += 1

                replan_result = await self._replan_action(
                    request_id,
                    original_user_message,
                    None,
                    details,
                    screenshot,
                )
                if not replan_result.get("success"):
                    continue
                plan = replan_result.get("plan", {})
                actions = self._extract_actions_from_plan(plan)
                _log(QQQ9, logging.INFO, "[background:%s] replan=%s", request_id, _safe_json(plan))
                if not actions:
                    extract_result = await self._extract_page_info(
                        request_id, original_user_message, screenshot, None
                    )
                    extracted_info = ""
                    if isinstance(extract_result, dict):
                        extracted_info = extract_result.get("extracted_info", "")
                    # 尝试从输出中提取 JSON 格式的数据
                    plan_from_extract = self._extract_json_from_text(extracted_info)
                    if plan_from_extract:
                        # 如果找到 JSON，按照 JSON 数据的指令去操作网页
                        actions_from_extract = self._extract_actions_from_plan(plan_from_extract)
                        if actions_from_extract:
                            actions = actions_from_extract
                            continue
                    # 如果是纯文本，继续之前的循环不改变（生成最终回复）
                    self._send_sse_event("replying", {"message": "Generating reply..."})
                    await self._generate_final_reply(request_id, original_user_message, extract_result)
                    break

            break
        self._send_sse_event("done", {})


    async def _execute_background_actions(
        self, request_id: str, actions: List[dict], automation
    ) -> Tuple[bool, Optional[dict], Optional[str]]:
        """执行后台操作（独立函数）"""
        actions_failed = False
        failed_action: Optional[dict] = None
        failed_error: Optional[str] = None

        for idx, action in enumerate(actions):
            # 清理URL
            if action.get("type") == "navigate":
                raw_url = action.get("url") or ""
                if isinstance(raw_url, str):
                    cleaned_url = raw_url.strip().strip("`").strip()
                    if cleaned_url.endswith(","):
                        cleaned_url = cleaned_url.rstrip(",")
                    action["url"] = cleaned_url
            
            _log(QQQ5, logging.INFO, "[background:%s] execute_action=%s", request_id, _safe_json(action))
            # 向前端仅发送正在执行的动作本身，不包含其他状态/错误/LLM 文本
            try:
                self._send_sse_event("action", {"action": action})
            except Exception:
                pass
            
            try:
                result = await automation.execute_action(action, "background")
                
                _log(QQQ5, logging.INFO, "[background:%s] action_result=%s", request_id, _safe_json(result))
                
                if not result.get("success"):
                    error_msg = result.get("error", "Unknown error")
                    _log(QQQ5, logging.ERROR, "[background:%s] action failed: %s", request_id, error_msg)
                    self._send_sse_event("error", {"message": f"Action failed: {error_msg}"})
                    actions_failed = True
                    failed_action = action
                    failed_error = error_msg
                    break
                else:
                    # 在操作成功后，添加2秒延迟
                    await asyncio.sleep(2)
            except Exception as e:
                error_msg = str(e)
                _log(QQQ5, logging.ERROR, "[background:%s] action exception: %s", request_id, error_msg)
                self._send_sse_event("error", {"message": f"Action exception: {error_msg}"})
                actions_failed = True
                failed_action = action
                failed_error = error_msg
                break

        return actions_failed, failed_action, failed_error


    async def _get_background_screenshot(self, request_id: str, automation) -> str:
        """获取后台页面截图（独立函数）"""
        screenshot = ""
        
        try:
            # 使用Playwright获取截图
            screenshot_action = {"type": "screenshot"}
            screenshot_result = await automation.execute_action(screenshot_action)
            if screenshot_result.get("success"):
                screenshot = screenshot_result.get("screenshot", "")
        except Exception as e:
            _log(QQQ5, logging.ERROR, "[background:%s] get_background_screenshot error: %s", request_id, str(e))
        
        return screenshot


    async def _plan_action(
        self,
        request_id: str,
        user_message: str,
        is_first: bool,
        screenshot: Optional[str] = None,
    ) -> dict:
        """使用 qwen3-vl-plus-2025-12-19 进行行动规划（流式）"""
        system_prompt = """You are a web automation planner for a desktop browser.

Given the user's request, output a plan as STRICT JSON array only:
[
    { "type": "click", "target": { "aria-label": "Sign in", "role": "button", "text": "Sign in", "visual_hint": { "x_ratio": 0.72, "y_ratio": 0.28, "area": "top-right" } } },
    { "type": "fill", "target": { "aria-label": "Email", "role": "input", "text": "Email",  "visual_hint": { "x_ratio": 0.5, "y_ratio": 0.4, "area": "center" } }, "value": "what user want" },
    { "type": "clear", "target": { "aria-label": "Email", "role": "input", "text": "Email",  "visual_hint": { "x_ratio": 0.5, "y_ratio": 0.4, "area": "center" } } },
    { "type": "hover", "target": { "aria-label": "Menu", "role": "button", "text": "Menu", "visual_hint": { "x_ratio": 0.1, "y_ratio": 0.1, "area": "top-left" } } },
    { "type": "scroll", "direction": "down", "distance": 800 }
]
Action types
- click: click on an element. Use "target" object to describe the element:
  * "aria-label": aria-label attribute of the element (e.g., "Search", "Menu").
  * "role": element role - "button", "link", "input", etc.
  * "text": optional, visible text of the element (e.g., "Sign in", "Submit"). Use this when element has visible text.
  * "role": element role - "button", "link", "input", etc.
  * "visual_hint": optional relative coordinates (0-1) to help locate the element:
    - "x_ratio": horizontal position ratio (0.0 = left, 1.0 = right)
    - "y_ratio": vertical position ratio (0.0 = top, 1.0 = bottom)
    - "area": optional semantic area description : top-left, top, top-right, center-left, center, center-right, bottom-left, bottom, bottom-right.
- fill: fill a form field. Use "target" to identify the input element, and "value" for the text to fill.
- clear: clear a form field. Use "target" to identify the input element.
- hover: hover over an element. Use "target" to identify the element.
- scroll: scroll the page (direction can be "up" or "down", distance is in pixels)

rules:
- For click, fill, clear, and hover: identify the target element using "target" object.
- "visual_hint" is optional but recommended to help locate elements accurately.
- "x_ratio" and "y_ratio" in visual_hint are relative to viewport (0.0 to 1.0), not absolute pixels.
- "area" in visual_hint is optional and provides semantic location (e.g., "top-right" for elements in the upper right area).
- Plan your actions strictly according to the page, do not rely on your imagination.
- Output JSON only (no markdown, no commentary)."""

        user_prompt = user_message

        try:
            _log(QQQ4, logging.INFO, "[plan:%s] user_prompt=%s", request_id, _truncate(user_prompt, _LOG_MAX_CHARS))
            if screenshot:
                user_content = [
                    {
                        "type": "image_url",
                        "image_url": {"url": screenshot},
                    },
                    {
                        "type": "text",
                        "text": user_prompt,
                    },
                ]
            else:
                user_content = [
                    {
                        "type": "text",
                        "text": user_prompt,
                    }
                ]
            messages = [
                {
                    "role": "system",
                    "content": [
                        {
                            "type": "text",
                            "text": system_prompt,
                        }
                    ],
                },
                {
                    "role": "user",
                    "content": user_content,
                },
            ]
            _log(
                QQQ4,
                logging.INFO,
                "[plan:%s] llm_request=%s",
                request_id,
                _safe_json(
                    {
                        "model": "qwen3-vl-plus-2025-12-19",
                        "stream": True,
                    }
                ),
            )
            _log(QQQ4, logging.DEBUG, "[plan:%s] system_prompt=%s", request_id, _truncate(system_prompt, _LOG_MAX_CHARS))
            start = time.time()
            completion = client.chat.completions.create(
                model="qwen3-vl-plus-2025-12-19",
                messages=messages,
                stream=True,
            )

            full_content = ""
            for chunk in completion:
                if stop_flag:
                    break
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = getattr(choice, "delta", None)
                if delta and getattr(delta, "content", None):
                    content = delta.content
                    full_content += content
                if getattr(choice, "finish_reason", None) is not None:
                    break

            _log(QQQ4, logging.INFO, "[plan:%s] llm_latency_ms=%d", request_id, int((time.time() - start) * 1000))
            _log(QQQ4, logging.INFO, "[plan:%s] llm_full=%s", request_id, _truncate(full_content, _LOG_MAX_CHARS))
            # 解析 JSON
            try:
                plan_json = self._parse_json_object(full_content)
                if plan_json:
                    _log(QQQ4, logging.INFO, "[plan:%s] parsed_plan=%s", request_id, _safe_json(plan_json))
                    return {"success": True, "plan": plan_json}
                # 记录解析失败的内容以便调试
                _log(QQQ4, logging.ERROR, "[plan:%s] parse_failed full_content=%s", request_id, _truncate(full_content, _LOG_MAX_CHARS))
                return {"success": False, "error": "Failed to parse plan JSON"}
            except json.JSONDecodeError as e:
                _log(QQQ4, logging.ERROR, "[plan:%s] invalid_json error=%s", request_id, str(e))
                return {"success": False, "error": f"Invalid plan JSON: {str(e)}"}

        except Exception as e:
            _log(QQQ4, logging.ERROR, "[plan:%s] error=%s", request_id, str(e))
            return {"success": False, "error": str(e)}

    async def _replan_action(
        self,
        request_id: str,
        original_user_message: str,
        url: Optional[str],
        failure_details: str,
        screenshot: str,
    ) -> dict:
        system_prompt = """You are a web automation planner for a desktop browser that is recovering from a failed attempt.

Given the user's original request, the URL, details about the previous failed actions, and a screenshot of the current page, output a new web automation plan as STRICT JSON array only:
[
    { "type": "click", "target": { "aria-label": "Sign in", "role": "button", "text": "Sign in", "visual_hint": { "x_ratio": 0.72, "y_ratio": 0.28, "area": "top-right" } } },
    { "type": "fill", "target": { "aria-label": "Email", "role": "input", "text": "Email",  "visual_hint": { "x_ratio": 0.5, "y_ratio": 0.4, "area": "center" } }, "value": "what user want" },
    { "type": "clear", "target": { "aria-label": "Email", "role": "input", "text": "Email",  "visual_hint": { "x_ratio": 0.5, "y_ratio": 0.4, "area": "center" } } },
    { "type": "hover", "target": { "aria-label": "Menu", "role": "button", "text": "Menu", "visual_hint": { "x_ratio": 0.1, "y_ratio": 0.1, "area": "top-left" } } },
    { "type": "scroll", "direction": "down", "distance": 800 }
]
Action types
- click: click on an element. Use "target" object to describe the element:
  * "aria-label": aria-label attribute of the element (e.g., "Search", "Menu").
  * "role": element role - "button", "link", "input", etc.
  * "text": optional, visible text of the element (e.g., "Sign in", "Submit"). Use this when element has visible text.
  * "visual_hint": optional relative coordinates (0-1) to help locate the element:
    - "x_ratio": horizontal position ratio (0.0 = left, 1.0 = right)
    - "y_ratio": vertical position ratio (0.0 = top, 1.0 = bottom)
    - "area": optional semantic area description : top-left, top, top-right, center-left, center, center-right, bottom-left, bottom, bottom-right.
- fill: fill a form field. Use "target" to identify the input element, and "value" for the text to fill.
- clear: clear a form field. Use "target" to identify the input element.
- hover: hover over an element. Use "target" to identify the element.
- scroll: scroll the page (direction can be "up" or "down", distance is in pixels)

rules:
- For click, fill, clear, and hover: identify the target element using "target" object.
- "visual_hint" is optional but recommended to help locate elements accurately.
- "x_ratio" and "y_ratio" in visual_hint are relative to viewport (0.0 to 1.0), not absolute pixels.
- "area" in visual_hint is optional and provides semantic location (e.g., "top-right" for elements in the upper right area).
- Consider that the previous attempt failed; avoid repeating obviously wrong actions.
- Use the screenshot and provided information to choose better steps.
- Plan your actions strictly according to the page, do not rely on your imagination.
- Output JSON only (no markdown, no commentary)."""


        url_text = url or ""
        details_text = failure_details or ""
        user_prompt = f"""Original user question:
{original_user_message}

Current URL:
{url_text}

Previous failure details:
{details_text}"""

        try:
            _log(QQQ5, logging.INFO, "[replan:%s] user_prompt=%s", request_id, _truncate(user_prompt, _LOG_MAX_CHARS))
            if screenshot:
                user_content = [
                    {
                        "type": "image_url",
                        "image_url": {"url": screenshot},
                    },
                    {
                        "type": "text",
                        "text": user_prompt,
                    },
                ]
            else:
                user_content = [
                    {
                        "type": "text",
                        "text": user_prompt,
                    }
                ]
            messages = [
                {
                    "role": "system",
                    "content": [
                        {
                            "type": "text",
                            "text": system_prompt,
                        }
                    ],
                },
                {
                    "role": "user",
                    "content": user_content,
                },
            ]
   
            _log(QQQ5, logging.DEBUG, "[replan:%s] system_prompt=%s", request_id, _truncate(system_prompt, _LOG_MAX_CHARS))
            start = time.time()
            completion = client.chat.completions.create(
                model="qwen3-vl-plus-2025-12-19",
                messages=messages,
                stream=True,
            )

            full_content = ""
            for chunk in completion:
                if stop_flag:
                    break
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = getattr(choice, "delta", None)
                if delta and getattr(delta, "content", None):
                    content = delta.content
                    full_content += content
                if getattr(choice, "finish_reason", None) is not None:
                    break

            _log(QQQ5, logging.INFO, "[replan:%s] llm_latency_ms=%d", request_id, int((time.time() - start) * 1000))
            _log(QQQ5, logging.INFO, "[replan:%s] llm_full=%s", request_id, _truncate(full_content, _LOG_MAX_CHARS))
            try:
                plan_json = self._parse_json_object(full_content)
                if plan_json:
                    _log(QQQ5, logging.INFO, "[replan:%s] parsed_plan=%s", request_id, _safe_json(plan_json))
                    return {"success": True, "plan": plan_json}
                # 记录解析失败的内容以便调试
                _log(QQQ5, logging.ERROR, "[replan:%s] parse_failed full_content=%s", request_id, _truncate(full_content, _LOG_MAX_CHARS))
                return {"success": False, "error": "Failed to parse replan JSON"}
            except json.JSONDecodeError as e:
                _log(QQQ5, logging.ERROR, "[replan:%s] invalid_json error=%s", request_id, str(e))
                return {"success": False, "error": f"Invalid replan JSON: {str(e)}"}

        except Exception as e:
            _log(QQQ5, logging.ERROR, "[replan:%s] error=%s", request_id, str(e))
            return {"success": False, "error": str(e)}

    async def _extract_page_info(self, request_id: str, user_message: str, screenshot: str, url: Optional[str]) -> dict:
        """使用 qwen3-vl-plus-2025-12-19 基于截图识别和提取页面信息（流式）"""
        if not screenshot:
            return {"success": False, "error": "没有截图"}

        system_prompt = """First, examine the page content. Then, judge if the information requested by the user can be obtained from the current page, and explain why. 
         If the information can be obtained, output the relevant information,Prefer factual details from the page.
         If not, output JSON only (no markdown, no commentary)webpage action plan to obtain the information.
[
    { "type": "click", "target": { "aria-label": "Sign in", "role": "button", "text": "Sign in", "visual_hint": { "x_ratio": 0.72, "y_ratio": 0.28, "area": "top-right" } } },
    { "type": "fill", "target": { "aria-label": "Email", "role": "input", "text": "Email",  "visual_hint": { "x_ratio": 0.5, "y_ratio": 0.4, "area": "center" } }, "value": "what user want" },
    { "type": "clear", "target": { "aria-label": "Email", "role": "input", "text": "Email",  "visual_hint": { "x_ratio": 0.5, "y_ratio": 0.4, "area": "center" } } },
    { "type": "hover", "target": { "aria-label": "Menu", "role": "button", "text": "Menu", "visual_hint": { "x_ratio": 0.1, "y_ratio": 0.1, "area": "top-left" } } },
    { "type": "scroll", "direction": "down", "distance": 800 }
]
Action types
- click: click on an element. Use "target" object to describe the element:
  * "aria-label": aria-label attribute of the element (e.g., "Search", "Menu").
  * "role": element role - "button", "link", "input", etc.
  * "text": optional, visible text of the element (e.g., "Sign in", "Submit"). Use this when element has visible text.
  * "visual_hint": optional relative coordinates (0-1) to help locate the element:
    - "x_ratio": horizontal position ratio (0.0 = left, 1.0 = right)
    - "y_ratio": vertical position ratio (0.0 = top, 1.0 = bottom)
    - "area": optional semantic area description : top-left, top, top-right, center-left, center, center-right, bottom-left, bottom, bottom-right.
- fill: fill a form field. Use "target" to identify the input element, and "value" for the text to fill.
- clear: clear a form field. Use "target" to identify the input element.
- hover: hover over an element. Use "target" to identify the element.
- scroll: scroll the page (direction can be "up" or "down", distance is in pixels)

rules:
- For click, fill, clear, and hover: identify the target element using "target" object.
- "visual_hint" is optional but recommended to help locate elements accurately.
- "x_ratio" and "y_ratio" in visual_hint are relative to viewport (0.0 to 1.0), not absolute pixels.
- "area" in visual_hint is optional and provides semantic location (e.g., "top-right" for elements in the upper right area).
- Plan your actions strictly according to the page, do not rely on your imagination."""
        url_text = url or ""

        user_prompt = f"""Original user question:
{user_message}

Current URL:
{url_text}"""
        try:
            _log(QQQ6, logging.INFO, "[extract:%s] user_message=%s", request_id, _truncate(user_message, _LOG_MAX_CHARS))
          

            messages = [
                {
                    "role": "system",
                    "content": [
                        {
                            "type": "text",
                            "text": system_prompt,
                        }
                    ],
                },
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "image_url",
                            "image_url": {"url": screenshot},
                        },
                        {
                            "type": "text",
                            "text": user_prompt,
                        },
                    ],
                },
            ]
            completion = client.chat.completions.create(
                model="qwen3-vl-plus-2025-12-19",
                messages=messages,
                stream=True,
                extra_body={
                    "enable_thinking": False,
                    "thinking_budget": 81920,
                },
            )

            reasoning_content = ""
            answer_content = ""

            start = time.time()
            for chunk in completion:
                if stop_flag:
                    break
                if not chunk.choices:
                    continue
                
                choice = chunk.choices[0]
                delta = getattr(choice, "delta", None)
                if not delta:
                    if getattr(choice, "finish_reason", None) is not None:
                        break
                    continue
                
                if hasattr(delta, "reasoning_content") and delta.reasoning_content:
                    # 仅在后端保存推理内容，不再推送到前端，避免对话框出现多余文本
                    reasoning_content += delta.reasoning_content
                    _log(
                        QQQ6,
                        logging.DEBUG,
                        "[extract:%s] llm_reasoning_chunk=%s",
                        request_id,
                        _truncate(delta.reasoning_content, _LOG_MAX_CHARS),
                    )
                else:
                    if delta.content:
                        # 仅聚合识别结果，不向前端流式推送
                        answer_content += delta.content
                if getattr(choice, "finish_reason", None) is not None:
                    break

            _log(QQQ6, logging.INFO, "[extract:%s] llm_latency_ms=%d", request_id, int((time.time() - start) * 1000))
            _log(QQQ6, logging.INFO, "[extract:%s] llm_full=%s", request_id, _truncate(answer_content, _LOG_MAX_CHARS))
            return {
                "success": True,
                "extracted_info": answer_content,
                "reasoning": reasoning_content
            }

        except Exception as e:
            _log(QQQ6, logging.ERROR, "[extract:%s] error=%s", request_id, str(e))
            return {"success": False, "error": str(e)}

    async def _generate_final_reply(self, request_id: str, user_message: str, extract_result: dict):
        """使用 qwen3-max-preview 生成最终回复（流式）"""
        extracted_info = extract_result.get("extracted_info", "")
        
        system_prompt = "Based on the user's question, summarize the information obtained from multiple websites."

        user_prompt = f"""User question: {user_message}

Extracted page information:
{extracted_info}"""

        try:
            _log(
                QQQ7,
                logging.INFO,
                "[final:%s] llm_request=%s",
                request_id,
                _safe_json(
                    {
                        "model": "qwen3-max-preview",
                        "stream": True,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                    }
                ),
            )
            _log(QQQ7, logging.DEBUG, "[final:%s] system_prompt=%s", request_id, _truncate(system_prompt, _LOG_MAX_CHARS))
            _log(QQQ7, logging.INFO, "[final:%s] user_prompt=%s", request_id, _truncate(user_prompt, _LOG_MAX_CHARS))
            start = time.time()
            completion = client.chat.completions.create(
                model="qwen3-max-preview",
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                stream=True,
            )

            full_reply = ""
            for chunk in completion:
                if stop_flag:
                    break
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = getattr(choice, "delta", None)
                if delta and getattr(delta, "content", None):
                    content = delta.content
                    full_reply += content
                    self._send_sse_event("replying", {"content": content})
                if getattr(choice, "finish_reason", None) is not None:
                    break
            _log(QQQ7, logging.INFO, "[final:%s] llm_latency_ms=%d", request_id, int((time.time() - start) * 1000))
            _log(QQQ7, logging.INFO, "[final:%s] llm_full=%s", request_id, _truncate(full_reply, _LOG_MAX_CHARS))

        except Exception as e:
            _log(QQQ7, logging.ERROR, "[final:%s] error=%s", request_id, str(e))
            self._send_sse_event("error", {"message": f"生成回复失败: {str(e)}"})

    async def _generate_direct_reply(self, request_id: str, user_message: str):
        system_prompt = "You are a helpful assistant inside a desktop AI browser."
        try:
            _log(
                QQQ8,
                logging.INFO,
                "[direct:%s] llm_request=%s",
                request_id,
                _safe_json(
                    {
                        "model": "qwen3-max-preview",
                        "stream": True,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_message},
                        ],
                    }
                ),
            )
            _log(QQQ8, logging.DEBUG, "[direct:%s] system_prompt=%s", request_id, _truncate(system_prompt, _LOG_MAX_CHARS))
            _log(QQQ8, logging.INFO, "[direct:%s] user_message=%s", request_id, _truncate(user_message, _LOG_MAX_CHARS))
            start = time.time()
            completion = client.chat.completions.create(
                model="qwen3-max-preview",
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_message},
                ],
                stream=True,
            )

            full_reply = ""
            for chunk in completion:
                if stop_flag:
                    break
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = getattr(choice, "delta", None)
                if delta and getattr(delta, "content", None):
                    content = delta.content
                    full_reply += content
                    self._send_sse_event("replying", {"content": content})
                if getattr(choice, "finish_reason", None) is not None:
                    break
            _log(QQQ8, logging.INFO, "[direct:%s] llm_latency_ms=%d", request_id, int((time.time() - start) * 1000))
            _log(QQQ8, logging.INFO, "[direct:%s] llm_full=%s", request_id, _truncate(full_reply, _LOG_MAX_CHARS))
        except Exception as e:
            _log(QQQ8, logging.ERROR, "[direct:%s] error=%s", request_id, str(e))
            self._send_sse_event("error", {"message": f"Failed to generate reply: {str(e)}"})


def run(host: str = "127.0.0.1", port: int = 8000):
    _ensure_bg_loop()
    server_address = (host, port)
    httpd = LimitedThreadingHTTPServer(server_address, ChatHandler)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    run()
