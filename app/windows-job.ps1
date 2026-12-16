$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class CapWorkerJob {
  [StructLayout(LayoutKind.Sequential)]
  struct Limits {
    public long UserProcess, UserJob;
    public uint Flags;
    public UIntPtr Min, Max;
    public uint Active;
    public UIntPtr Affinity;
    public uint Priority, Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Extended {
    public Limits Basic;
    public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Startup {
    public uint Size;
    public IntPtr Reserved, Desktop, Title;
    public uint X, Y, XSize, YSize, Columns, Rows, Fill, Flags;
    public ushort Show, ReservedSize;
    public IntPtr Reserved2, Input, Output, Error;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo {
    public IntPtr Process, Thread;
    public uint PID, TID;
  }
  [DllImport("kernel32", ExactSpelling = true, SetLastError = true)]
  static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
  [DllImport("kernel32", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int kind, ref Extended limits, uint size);
  [DllImport("kernel32", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr GetStdHandle(int id);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("kernel32", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  static extern bool CreateProcessW(string app, StringBuilder command, IntPtr proc, IntPtr thread,
    bool inherit, uint flags, IntPtr env, string cwd, ref Startup startup, out ProcessInfo info);
  [DllImport("kernel32", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr handle, out uint code);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  static Exception Error(string step) { return new Win32Exception(Marshal.GetLastWin32Error(), step); }

  public static int Run(string exe, string cmd) {
    // The supervisor is the sole owner of the non-inheritable Job handle.
    // On normal exit or termination Windows closes it and stops Job members.
    var job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    if (job == IntPtr.Zero) throw Error("CreateJobObject");
    try {
      var limit = new Extended();
      limit.Basic.Flags = 0x00002000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, no breakaway
      if (!SetInformationJobObject(job, 9, ref limit, (uint)Marshal.SizeOf(typeof(Extended)))) throw Error("SetInformationJobObject");
      if (!AssignProcessToJobObject(job, GetCurrentProcess())) throw Error("AssignProcessToJobObject");
    } catch { CloseHandle(job); throw; }
    var startup = new Startup();
    startup.Size = (uint)Marshal.SizeOf(typeof(Startup));
    startup.Flags = 0x100; // STARTF_USESTDHANDLES
    startup.Input = GetStdHandle(-10);
    startup.Output = GetStdHandle(-11);
    startup.Error = GetStdHandle(-12);
    foreach (var h in new IntPtr[] { startup.Input, startup.Output, startup.Error })
      if (h == IntPtr.Zero || h == new IntPtr(-1) || !SetHandleInformation(h, 1, 1)) throw Error("Worker standard handles");
    ProcessInfo info;
    if (!CreateProcessW(exe, new StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, true,
      0x08000000, IntPtr.Zero, null, ref startup, out info)) throw Error("CreateProcess worker");
    CloseHandle(info.Thread);
    try {
      uint code;
      if (WaitForSingleObject(info.Process, 0xffffffff) != 0 || !GetExitCodeProcess(info.Process, out code))
        throw Error("Wait for worker");
      return unchecked((int)code);
    } finally { CloseHandle(info.Process); }
  }
}
'@
  $exe = $env:CAP_JOB_EXE
  $cmd = $env:CAP_JOB_COMMAND
  Remove-Item Env:CAP_JOB_EXE, Env:CAP_JOB_COMMAND
  $code = [CapWorkerJob]::Run($exe, $cmd)
  exit $code
} catch {
  [Console]::Error.WriteLine('Cap Tools Windows Job setup failed: ' + $_.Exception.Message)
  exit 125
}
