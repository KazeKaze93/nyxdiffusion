//! The engine's processes in one Windows job object: closing the job (when the app quits, or
//! crashes) ends them all, ComfyUI included, which the launcher script starts as its own child.
//! Elsewhere each process is started in a process group of its own (`own_group`), and the
//! groups are ended together: SIGTERM, then SIGKILL to what is still there 5 seconds later.

#[cfg(windows)]
mod imp {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    pub struct Job(HANDLE);

    // The handle is only used through the job object functions, which may be called from any thread.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn new() -> Option<Job> {
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return None;
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let done = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const core::ffi::c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if done == 0 {
                    CloseHandle(handle);
                    return None;
                }
                Some(Job(handle))
            }
        }

        pub fn add(&self, child: &std::process::Child) -> bool {
            unsafe { AssignProcessToJobObject(self.0, child.as_raw_handle() as HANDLE) != 0 }
        }

        pub fn kill(&self) {
            unsafe {
                TerminateJobObject(self.0, 1);
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

#[cfg(windows)]
pub fn own_group(_command: &mut std::process::Command) {}

#[cfg(not(windows))]
mod imp {
    use std::process::{Command, Stdio};

    /// The process groups of the engine's processes: each was started with `own_group`, so its
    /// group id is its process id, and ComfyUI, started by the launcher script, is in it too.
    pub struct Job(std::sync::Mutex<Vec<u32>>);

    fn signal(name: &str, groups: &[u32]) {
        for group in groups {
            // A negative id names the whole group.
            let _ = Command::new("kill")
                .args([name, "--", &format!("-{group}")])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }

    impl Job {
        pub fn new() -> Option<Job> {
            Some(Job(std::sync::Mutex::new(Vec::new())))
        }

        pub fn add(&self, child: &std::process::Child) -> bool {
            self.0.lock().unwrap().push(child.id());
            true
        }

        /// SIGTERM now; SIGKILL 5 seconds later, on a thread of its own, so the caller does not wait.
        pub fn kill(&self) {
            let groups = std::mem::take(&mut *self.0.lock().unwrap());
            if groups.is_empty() {
                return;
            }
            signal("-TERM", &groups);
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(5));
                signal("-KILL", &groups);
            });
        }
    }
}

/// Starts the command's process in a process group of its own, which `Job` ends as a whole.
#[cfg(not(windows))]
pub fn own_group(command: &mut std::process::Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

pub use imp::Job;
