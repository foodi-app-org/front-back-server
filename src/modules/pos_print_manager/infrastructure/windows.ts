import {
 defaultProfile, Device, Driver, PrinterProfile, SubmitResult
} from '../domain/types'
import { parseWindowsPrinters } from './discovery'
import { run } from './process'
// Static PowerShell + Win32 interop. Request content only via stdin JSON; never interpolated into script.
const winspool = String.raw`
using System;
using System.Runtime.InteropServices;
public static class PosRaw {
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public class DOC { public string pDocName; public string pOutputFile; public string pDatatype; }
 [DllImport("winspool.drv", EntryPoint="OpenPrinterW", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool OpenPrinter(string n,out IntPtr h,IntPtr d);
 [DllImport("winspool.drv", EntryPoint="StartDocPrinterW", CharSet=CharSet.Unicode, SetLastError=true)] static extern int StartDocPrinter(IntPtr h,int l,[In] DOC d);
 [DllImport("winspool.drv", SetLastError=true)] static extern bool StartPagePrinter(IntPtr h);
 [DllImport("winspool.drv", SetLastError=true)] static extern bool WritePrinter(IntPtr h,byte[] b,int c,out int w);
 [DllImport("winspool.drv", SetLastError=true)] static extern bool EndPagePrinter(IntPtr h);
 [DllImport("winspool.drv", SetLastError=true)] static extern bool EndDocPrinter(IntPtr h);
 [DllImport("winspool.drv", SetLastError=true)] static extern bool AbortPrinter(IntPtr h);
 [DllImport("winspool.drv", SetLastError=true)] static extern bool ClosePrinter(IntPtr h);
 static void Check(bool b) { if(!b) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()); }
 public static int Send(string name,byte[] data,string title) {
  IntPtr h; Check(OpenPrinter(name,out h,IntPtr.Zero)); bool started=false;
  try { int id=StartDocPrinter(h,1,new DOC{pDocName=title,pDatatype="RAW"}); Check(id>0); started=true;
   Check(StartPagePrinter(h)); int n; Check(WritePrinter(h,data,data.Length,out n)); if(n!=data.Length) throw new System.IO.IOException("Partial write");
   Check(EndPagePrinter(h)); Check(EndDocPrinter(h)); started=false; return id;
  } finally { if(started) AbortPrinter(h); ClosePrinter(h); }
 }
}`
const pre = '$ErrorActionPreference=\'Stop\'; [Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); '
const encoded=(script:string)=>Buffer.from(pre+script,'utf16le').toString('base64')

export const POWERSHELL = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
export const LIST_SCRIPT = 'ConvertTo-Json -InputObject @((Get-CimInstance -ClassName Win32_Printer | Select-Object Name, ShareName, DriverName, Comment, PortName, Default, WorkOffline, PrinterStatus, DetectedErrorState)) -Compress'
export const SEND_SCRIPT = `Add-Type -TypeDefinition @'\n${winspool}\n'@\n$r=[Console]::In.ReadToEnd() | ConvertFrom-Json; [PosRaw]::Send($r.name,[Convert]::FromBase64String($r.data),$r.title)`
export const CLEAR_SCRIPT = '$r=[Console]::In.ReadToEnd() | ConvertFrom-Json; Get-PrintJob -PrinterName $r.name | Remove-PrintJob'
export const RESUME_SCRIPT = '$r=[Console]::In.ReadToEnd() | ConvertFrom-Json; Get-CimInstance -ClassName Win32_Printer | Where-Object { $_.Name -eq $r.name } | Invoke-CimMethod -MethodName Resume | Out-Null'
export const REMOVE_SCRIPT = '$r=[Console]::In.ReadToEnd() | ConvertFrom-Json; Remove-Printer -Name $r.name'
/** Scripts are constant; the printer name and bytes only travel as JSON on stdin. */
export const psArgs = (script: string): string[] => ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(script)]

export class WindowsDriver implements Driver {
  readonly name = 'windows'

  constructor(private readonly profile: PrinterProfile = defaultProfile, private readonly runner = run) {}

  async list(): Promise<Device[]> {
    return parseWindowsPrinters(await this.runner(POWERSHELL, psArgs(LIST_SCRIPT), undefined, 20000), this.profile)
  }

  async submit(device: Device, data: Buffer, jobId: string): Promise<SubmitResult> {
    const input = Buffer.from(JSON.stringify({ name: device.target, data: data.toString('base64'), title: `POS-${jobId}` }), 'utf8')
    const result = await this.runner(POWERSHELL, psArgs(SEND_SCRIPT), input, 20000)

    return { state: 'accepted', reference: result.trim() }
  }

  async removePrinter(device: Device): Promise<void> {
    await this.runner(POWERSHELL, psArgs(REMOVE_SCRIPT), Buffer.from(JSON.stringify({ name: device.target }), 'utf8'), 20000)
  }

  async resumeQueue(device: Device): Promise<void> {
    await this.runner(POWERSHELL, psArgs(RESUME_SCRIPT), Buffer.from(JSON.stringify({ name: device.target }), 'utf8'), 20000)
  }

  async clearQueue(device: Device): Promise<void> {
    await this.runner(POWERSHELL, psArgs(CLEAR_SCRIPT), Buffer.from(JSON.stringify({ name: device.target }), 'utf8'), 20000)
  }
}
