export const FRONT_LOG_ENABLED = true    //false, true

export const log = (...args: unknown[]): void => {
  if (FRONT_LOG_ENABLED) {
    console.log(...args)
  }
}

export const info = (...args: unknown[]): void => {
  if (FRONT_LOG_ENABLED) {
    console.info(...args)
  }
}

export const warn = (...args: unknown[]): void => {
  if (FRONT_LOG_ENABLED) {
    console.warn(...args)
  }
}

export const error = (...args: unknown[]): void => {
  if (FRONT_LOG_ENABLED) {
    console.error(...args)
  }
}

export const debug = (...args: unknown[]): void => {
  if (FRONT_LOG_ENABLED) {
    console.debug(...args)
  }
}
