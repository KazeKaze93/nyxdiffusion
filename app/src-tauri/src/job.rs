//! The engine's processes in one Windows job object: closing the job (when the app quits, or
//! crashes) ends them all, the processes the engine starts included.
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

        /// Windows ends them at once: there is nothing to wait for.
        pub fn end(&self) {
            self.kill();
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
    /// group id is its process id, and what the engine starts is in it too.
    pub struct Job(std::sync::Mutex<Vec<u32>>);

    /// Whether it reached all of them ("-0" only asks whether they are there).
    fn signal(name: &str, groups: &[u32]) -> bool {
        let mut reached = true;
        for group in groups {
            // A negative id names the whole group.
            let sent = Command::new("kill")
                .args([name, "--", &format!("-{group}")])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            reached &= sent.is_ok_and(|status| status.success());
        }
        reached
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

        /// As `kill`, but gone when it returns: before the app ends, whose threads end with it.
        /// SIGTERM, at most 5 seconds for it, then SIGKILL.
        pub fn end(&self) {
            let mut groups = std::mem::take(&mut *self.0.lock().unwrap());
            signal("-TERM", &groups);
            for _ in 0..50 {
                groups.retain(|group| signal("-0", &[*group]));
                if groups.is_empty() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            signal("-KILL", &groups);
        }
    }
}

/// Starts the command's process in a process group of its own, which `Job` ends as a whole.
/// On Linux it is also told to end (SIGTERM) when the app itself dies, killed or crashed, as
/// Windows' job object does: `Job` is then never asked. That word comes when the thread that
/// started it ends; the engine's and the install's are started by the thread that waits for
/// them, so it lives as long as they do. What the engine starts in turn is not told (it is in
/// the group, which a kill of the app does not reach).
#[cfg(not(windows))]
pub fn own_group(command: &mut std::process::Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
    #[cfg(target_os = "linux")]
    {
        let parent = std::process::id();
        // SAFETY: between fork and exec only prctl and getppid run, both async-signal-safe.
        unsafe {
            command.pre_exec(move || end_with_parent(parent));
        }
    }
}

/// In the child before exec: SIGTERM when the parent dies, and an error (no start) when it died
/// already, before the word was asked for.
#[cfg(target_os = "linux")]
fn end_with_parent(parent: u32) -> std::io::Result<()> {
    // SAFETY: plain system calls with no pointers.
    unsafe {
        if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
            return Err(std::io::Error::last_os_error());
        }
        if libc::getppid() as u32 != parent {
            return Err(std::io::Error::other("the app ended while the engine was being started"));
        }
    }
    Ok(())
}

pub use imp::Job;

#[cfg(all(test, not(windows)))]
mod tests {
    use super::*;
    use std::process::Command;
    use std::time::{Duration, Instant};

    /// Whether the process group has anything in it still.
    fn there(group: u32) -> bool {
        Command::new("kill").args(["-0", "--", &format!("-{group}")]).stderr(std::process::Stdio::null()).status().unwrap().success()
    }

    #[test]
    fn linux_006_a_busy_engine_is_gone_when_the_app_ends() {
        for (script, longest) in [("trap '' TERM; while :; do sleep 0.1; done", 9), ("sleep 60", 3)] {
            let mut command = Command::new("sh");
            command.args(["-c", script]);
            own_group(&mut command);
            let mut child = command.spawn().unwrap();
            let group = child.id();
            let job = Job::new().unwrap();
            job.add(&child);
            // As the engine's thread does: it waits for the process, so that none is left behind.
            let waits = std::thread::spawn(move || child.wait());
            std::thread::sleep(Duration::from_millis(300));
            let began = Instant::now();
            job.end();
            assert!(began.elapsed() < Duration::from_secs(longest), "{script}: {:?}", began.elapsed());
            waits.join().unwrap().unwrap();
            assert!(!there(group), "{script}");
        }
    }
}
