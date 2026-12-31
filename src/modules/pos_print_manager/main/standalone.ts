import { bootstrapPrintManager, stopPrintManager } from './bootstrap'
let stopping=false
const stop=()=>{if(stopping)return;stopping=true;void stopPrintManager().then(()=>{process.exitCode=0},()=>{process.exitCode=1})}

process.once('SIGINT',stop);process.once('SIGTERM',stop)
void bootstrapPrintManager().then(handle=>{if(!handle&&!stopping)process.exitCode=1})
