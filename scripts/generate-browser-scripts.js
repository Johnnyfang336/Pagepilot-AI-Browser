// 构建时脚本：将编译后的浏览器脚本转换为 TypeScript 常量
import { readFileSync, writeFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const OUT_DIR = join(__dirname, '../out/browser-utils')
const GENERATED_FILE = join(__dirname, '../electron/browser-scripts-generated.ts')

function cleanScript(script) {
  return script
    .replace(/^"use strict";\s*/gm, '')
    .replace(/Object\.defineProperty\(exports, "__esModule", \{ value: true \}\);?\s*/g, '')
    .replace(/exports\.\w+\s*=\s*\w+;?\s*/g, '')
    .trim()
}

function generateScripts() {
  try {
    const elementFinderUtils = readFileSync(join(OUT_DIR, 'element-finder-utils.js'), 'utf-8')
    const browserActionScripts = readFileSync(join(OUT_DIR, 'browser-action-scripts.js'), 'utf-8')
    
    const cleanedElementFinder = cleanScript(elementFinderUtils)
    const cleanedBrowserAction = cleanScript(browserActionScripts)
    
    const generatedContent = `// 自动生成的文件，请勿手动编辑
// 此文件由 scripts/generate-browser-scripts.js 生成

export const ELEMENT_FINDER_UTILS_SCRIPT = ${JSON.stringify(cleanedElementFinder)};

export const BROWSER_ACTION_SCRIPTS = ${JSON.stringify(cleanedBrowserAction)};
`
    
    writeFileSync(GENERATED_FILE, generatedContent, 'utf-8')
    console.log('✓ 成功生成 browser-scripts-generated.ts')
  } catch (error) {
    console.error('✗ 生成脚本失败:', error)
    process.exit(1)
  }
}

generateScripts()
