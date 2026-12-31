import { guardConsole } from '../../utils/logger.utils'

// Side effect on import: it must run before any module can print.
guardConsole()
