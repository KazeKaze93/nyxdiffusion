//! The steps of the pictures made since the app was started, for the page to run back through:
//! the engine hands each picture's frames as one JPEG strip, the first step on the left
//! (`nyxdiffusion/live.py`, path()). They are kept in memory only, the oldest let go when there
//! are too many, and are gone when the app closes.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use axum::body::Bytes;

/// The strips kept at most, in bytes: a picture's is about 100 KB.
pub const MOST: usize = 64 * 1024 * 1024;
/// One strip at most.
pub const MOST_ONE: usize = 8 * 1024 * 1024;

#[derive(Default)]
struct Held {
    strips: HashMap<String, (Bytes, usize)>,
    order: VecDeque<String>,
    size: usize,
}

pub struct Paths {
    most: usize,
    held: Mutex<Held>,
}

impl Default for Paths {
    fn default() -> Self {
        Paths::new(MOST)
    }
}

impl Paths {
    pub fn new(most: usize) -> Self {
        Paths { most, held: Mutex::default() }
    }

    /// Keep a picture's strip of `count` frames, in place of the one it had.
    pub fn keep(&self, id: &str, count: usize, strip: Bytes) {
        let mut held = self.held.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let held = &mut *held;
        if let Some((old, _)) = held.strips.remove(id) {
            held.size -= old.len();
            held.order.retain(|one| one != id);
        }
        held.size += strip.len();
        held.strips.insert(id.to_string(), (strip, count));
        held.order.push_back(id.to_string());
        while held.size > self.most {
            let Some(oldest) = held.order.pop_front() else { break };
            if let Some((gone, _)) = held.strips.remove(&oldest) {
                held.size -= gone.len();
            }
        }
    }

    /// A picture's strip and how many frames it has.
    pub fn of(&self, id: &str) -> Option<(Bytes, usize)> {
        self.held.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).strips.get(id).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strip(size: usize) -> Bytes {
        Bytes::from(vec![7u8; size])
    }

    #[test]
    fn the_oldest_go_when_there_are_too_many() {
        let paths = Paths::new(100);
        for id in ["a", "b", "c"] {
            paths.keep(id, 5, strip(40));
        }
        assert!(paths.of("a").is_none());
        assert_eq!(paths.of("b").map(|(bytes, count)| (bytes.len(), count)), Some((40, 5)));
        assert!(paths.of("c").is_some());
        // Exactly full is not too many.
        paths.keep("d", 1, strip(20));
        assert!(paths.of("b").is_some() && paths.of("d").is_some());
    }

    #[test]
    fn a_strip_kept_again_takes_the_place_of_the_old_one() {
        let paths = Paths::new(100);
        paths.keep("a", 5, strip(60));
        paths.keep("b", 5, strip(30));
        paths.keep("a", 9, strip(70));
        assert_eq!(paths.of("a").map(|(bytes, count)| (bytes.len(), count)), Some((70, 9)));
        assert!(paths.of("b").is_some(), "the old strip no longer counts");
        // Kept again it is the newest: the other goes first.
        paths.keep("c", 1, strip(10));
        assert!(paths.of("b").is_none() && paths.of("a").is_some());
        // One larger than all the room is not kept, and leaves the room empty for the next.
        paths.keep("d", 1, strip(200));
        assert!(paths.of("d").is_none() && paths.of("a").is_none());
        paths.keep("e", 1, strip(100));
        assert!(paths.of("e").is_some());
    }
}
