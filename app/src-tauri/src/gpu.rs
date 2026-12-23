//! The graphics cards of this machine, by maker and memory: DXGI on Windows, /sys/class/drm on
//! Linux, without starting a program; `nvidia-smi` only when neither says (ROADMAP section 12,
//! item 4). The setup tells from it whether the engine runs on a card (torch for CUDA) or on the processor, and
//! warns of a card with too little memory.

use std::process::{Command, Stdio};

/// Below this much memory a card is said to be small at setup.
pub const LOW_MEMORY: u64 = 6 * 1024 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Maker {
    Nvidia,
    Amd,
    Intel,
    Other,
}

impl Maker {
    /// By the PCI vendor id.
    pub fn of(vendor: u32) -> Maker {
        match vendor {
            0x10de => Maker::Nvidia,
            0x1002 | 0x1022 => Maker::Amd,
            0x8086 => Maker::Intel,
            _ => Maker::Other,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Card {
    pub maker: Maker,
    pub name: String,
    /// Its own memory in bytes; 0 when it is not known.
    pub memory: u64,
}

impl Card {
    /// "NVIDIA GeForce RTX 5080, 16 GB".
    pub fn said(&self) -> String {
        if self.memory == 0 {
            self.name.clone()
        } else {
            format!("{}, {} GB", self.name, gigabytes(self.memory))
        }
    }
}

/// Bytes as whole GB, rounded to the nearest (a 16 GB card reports a little less).
pub fn gigabytes(bytes: u64) -> u64 {
    (bytes + 512 * 1024 * 1024) / (1024 * 1024 * 1024)
}

/// The machine's cards, most memory first; empty when none can be told.
pub fn cards() -> Vec<Card> {
    let mut found = own_cards();
    if !found.iter().any(|card| card.maker == Maker::Nvidia) {
        found.extend(by_nvidia_smi());
    }
    found.sort_by_key(|card| std::cmp::Reverse(card.memory));
    found
}

/// The NVIDIA card with the most memory (of cards sorted as `cards` gives them), the one the
/// engine runs on.
pub fn nvidia(cards: &[Card]) -> Option<&Card> {
    cards.iter().find(|card| card.maker == Maker::Nvidia)
}

/// What the setup says of the cards: whether the engine can run on one (an NVIDIA card), the name
/// of that card (or of every card, with their memory, when there is none), and its memory in GB
/// when it is under LOW_MEMORY.
pub fn for_setup(cards: &[Card]) -> (bool, String, Option<u64>) {
    match nvidia(cards) {
        Some(card) => (true, card.name.clone(), Some(card.memory).filter(|memory| *memory > 0 && *memory < LOW_MEMORY).map(gigabytes)),
        None => (false, cards.iter().map(Card::said).collect::<Vec<_>>().join("; "), None),
    }
}

/// Lines of `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits` (MiB).
pub fn parse_nvidia_smi(text: &str) -> Vec<Card> {
    text.lines()
        .filter_map(|line| {
            let (name, memory) = line.rsplit_once(',')?;
            let name = name.trim();
            if name.is_empty() {
                return None;
            }
            let memory = memory.trim().parse::<u64>().map_or(0, |mib| mib * 1024 * 1024);
            Some(Card { maker: Maker::Nvidia, name: name.to_string(), memory })
        })
        .collect()
}

fn by_nvidia_smi() -> Vec<Card> {
    let mut command = Command::new("nvidia-smi");
    command.args(["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    match command.output() {
        Ok(output) if output.status.success() => parse_nvidia_smi(&String::from_utf8_lossy(&output.stdout)),
        _ => Vec::new(),
    }
}

#[cfg(windows)]
fn own_cards() -> Vec<Card> {
    dxgi::cards()
}

#[cfg(target_os = "linux")]
fn own_cards() -> Vec<Card> {
    drm_cards(std::path::Path::new("/sys/class/drm"))
}

#[cfg(not(any(windows, target_os = "linux")))]
fn own_cards() -> Vec<Card> {
    Vec::new()
}

/// The cards under a /sys/class/drm: each `cardN` (not its outputs, `cardN-HDMI-A-1`) with its
/// device's `vendor`, and `mem_info_vram_total` where the driver gives it (amdgpu does; NVIDIA's
/// does not, so its memory comes from nvidia-smi then). The name is the PCI ids, as nothing in
/// sysfs names the card.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn drm_cards(drm: &std::path::Path) -> Vec<Card> {
    let Ok(entries) = std::fs::read_dir(drm) else { return Vec::new() };
    let mut names: Vec<String> = entries
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.strip_prefix("card").is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit())))
        .collect();
    names.sort();
    let hex = |text: String| u32::from_str_radix(text.trim().trim_start_matches("0x"), 16).ok();
    names
        .into_iter()
        .filter_map(|name| {
            let device = drm.join(&name).join("device");
            let vendor = hex(std::fs::read_to_string(device.join("vendor")).ok()?)?;
            let id = std::fs::read_to_string(device.join("device")).ok().and_then(hex).unwrap_or(0);
            let memory = std::fs::read_to_string(device.join("mem_info_vram_total")).ok().and_then(|text| text.trim().parse::<u64>().ok()).unwrap_or(0);
            let maker = Maker::of(vendor);
            let label = match maker {
                Maker::Nvidia => "NVIDIA",
                Maker::Amd => "AMD",
                Maker::Intel => "Intel",
                Maker::Other => "A",
            };
            Some(Card { maker, name: format!("{label} graphics card ({vendor:04x}:{id:04x})"), memory })
        })
        .collect()
}

#[cfg(windows)]
mod dxgi {
    //! DXGI by hand: windows-sys has none of its COM interfaces, so the two calls needed go
    //! through the vtables (IDXGIFactory1::EnumAdapters1, IDXGIAdapter1::GetDesc1, Release).
    use super::{Card, Maker};
    use std::ffi::c_void;

    #[repr(C)]
    struct Guid(u32, u16, u16, [u8; 8]);

    /// {770aae78-f26f-4dba-a829-253c83d1b387}
    const IID_IDXGI_FACTORY1: Guid = Guid(0x770a_ae78, 0xf26f, 0x4dba, [0xa8, 0x29, 0x25, 0x3c, 0x83, 0xd1, 0xb3, 0x87]);
    const NOT_FOUND: i32 = 0x887A_0002_u32 as i32;
    const SOFTWARE: u32 = 2;

    #[repr(C)]
    struct Desc1 {
        description: [u16; 128],
        vendor: u32,
        device: u32,
        subsystem: u32,
        revision: u32,
        dedicated_video: usize,
        dedicated_system: usize,
        shared_system: usize,
        luid: (u32, i32),
        flags: u32,
    }

    #[link(name = "dxgi")]
    extern "system" {
        fn CreateDXGIFactory1(riid: *const Guid, factory: *mut *mut c_void) -> i32;
    }

    type Release = unsafe extern "system" fn(*mut c_void) -> u32;
    type EnumAdapters1 = unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void) -> i32;
    type GetDesc1 = unsafe extern "system" fn(*mut c_void, *mut Desc1) -> i32;

    /// The function at `index` of a COM object's vtable.
    unsafe fn slot(object: *mut c_void, index: usize) -> *const c_void {
        let table = *(object as *const *const *const c_void);
        *table.add(index)
    }

    pub fn cards() -> Vec<Card> {
        let mut found = Vec::new();
        unsafe {
            let mut factory: *mut c_void = std::ptr::null_mut();
            if CreateDXGIFactory1(&IID_IDXGI_FACTORY1, &mut factory) < 0 || factory.is_null() {
                return found;
            }
            let enum_adapters: EnumAdapters1 = std::mem::transmute(slot(factory, 12));
            for index in 0..64 {
                let mut adapter: *mut c_void = std::ptr::null_mut();
                let done = enum_adapters(factory, index, &mut adapter);
                if done == NOT_FOUND || done < 0 || adapter.is_null() {
                    break;
                }
                let get_desc: GetDesc1 = std::mem::transmute(slot(adapter, 10));
                let mut desc: Desc1 = std::mem::zeroed();
                if get_desc(adapter, &mut desc) >= 0 && desc.flags & SOFTWARE == 0 {
                    let end = desc.description.iter().position(|&unit| unit == 0).unwrap_or(desc.description.len());
                    let name = String::from_utf16_lossy(&desc.description[..end]).trim().to_string();
                    found.push(Card { maker: Maker::of(desc.vendor), name, memory: desc.dedicated_video as u64 });
                }
                let release: Release = std::mem::transmute(slot(adapter, 2));
                release(adapter);
            }
            let release: Release = std::mem::transmute(slot(factory, 2));
            release(factory);
        }
        // A card can be listed more than once (a laptop's two ways to the screen).
        let mut once: Vec<Card> = Vec::new();
        for card in found {
            if !once.contains(&card) {
                once.push(card);
            }
        }
        once
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makers_by_their_pci_ids() {
        assert_eq!([Maker::of(0x10de), Maker::of(0x1002), Maker::of(0x1022), Maker::of(0x8086), Maker::of(0x1414), Maker::of(0)],
                   [Maker::Nvidia, Maker::Amd, Maker::Amd, Maker::Intel, Maker::Other, Maker::Other]);
    }

    #[test]
    fn memory_said_in_whole_gigabytes() {
        let gb = 1024 * 1024 * 1024;
        assert_eq!([gigabytes(0), gigabytes(16 * gb - 300 * 1024 * 1024), gigabytes(16 * gb), gigabytes(gb / 2), gigabytes(gb / 2 - 1)], [0, 16, 16, 1, 0]);
        let card = Card { maker: Maker::Nvidia, name: "NVIDIA GeForce RTX 5080".into(), memory: 16_303 * 1024 * 1024 };
        assert_eq!(card.said(), "NVIDIA GeForce RTX 5080, 16 GB");
        assert_eq!(Card { memory: 0, ..card }.said(), "NVIDIA GeForce RTX 5080");
    }

    #[test]
    fn what_the_setup_says() {
        let gb = 1024 * 1024 * 1024;
        let card = |maker, name: &str, memory| Card { maker, name: name.into(), memory };
        let big = card(Maker::Nvidia, "RTX 5080", 16 * gb);
        let small = card(Maker::Nvidia, "GTX 1650", 4 * gb);
        let amd = card(Maker::Amd, "Radeon", 2 * gb);
        assert_eq!(for_setup(&[big.clone(), amd.clone()]), (true, "RTX 5080".into(), None));
        assert_eq!(for_setup(&[amd.clone(), small.clone()]), (true, "GTX 1650".into(), Some(4)));
        assert_eq!(for_setup(&[card(Maker::Nvidia, "Unknown", 0)]), (true, "Unknown".into(), None));
        assert_eq!(for_setup(&[card(Maker::Nvidia, "Edge", LOW_MEMORY)]), (true, "Edge".into(), None));
        assert_eq!(for_setup(&[card(Maker::Nvidia, "Under", LOW_MEMORY - 1)]).2, Some(6));
        assert_eq!(for_setup(&[amd.clone(), card(Maker::Intel, "Arc", 0)]), (false, "Radeon, 2 GB; Arc".into(), None));
        assert_eq!(for_setup(&[]), (false, String::new(), None));
    }

    #[test]
    fn what_nvidia_smi_says() {
        assert_eq!(
            parse_nvidia_smi("NVIDIA GeForce RTX 5080, 16303\r\nTesla T4, 15360\n\n, 5\nOdd, Name, x\n"),
            vec![
                Card { maker: Maker::Nvidia, name: "NVIDIA GeForce RTX 5080".into(), memory: 16303 * 1024 * 1024 },
                Card { maker: Maker::Nvidia, name: "Tesla T4".into(), memory: 15360 * 1024 * 1024 },
                Card { maker: Maker::Nvidia, name: "Odd, Name".into(), memory: 0 },
            ]
        );
        assert!(parse_nvidia_smi("").is_empty());
    }

    #[test]
    fn cards_under_sys_class_drm() {
        let drm = std::env::temp_dir().join(format!("nyxd-drm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&drm);
        let card = |name: &str, files: &[(&str, &str)]| {
            let device = drm.join(name).join("device");
            std::fs::create_dir_all(&device).unwrap();
            for (file, text) in files {
                std::fs::write(device.join(file), text).unwrap();
            }
        };
        card("card0", &[("vendor", "0x8086\n"), ("device", "0x9a49\n")]);
        card("card1", &[("vendor", "0x1002\n"), ("device", "0x744c\n"), ("mem_info_vram_total", "25753026560\n")]);
        card("card1-DP-1", &[("vendor", "0x1002\n")]);
        card("card2", &[("vendor", "0x10de\n"), ("device", "0x2c02\n")]);
        card("card3", &[("vendor", "nonsense\n")]);
        card("card4", &[]);
        card("renderD128", &[("vendor", "0x1002\n")]);
        let found = drm_cards(&drm);
        assert_eq!(
            found,
            vec![
                Card { maker: Maker::Intel, name: "Intel graphics card (8086:9a49)".into(), memory: 0 },
                Card { maker: Maker::Amd, name: "AMD graphics card (1002:744c)".into(), memory: 25_753_026_560 },
                Card { maker: Maker::Nvidia, name: "NVIDIA graphics card (10de:2c02)".into(), memory: 0 },
            ]
        );
        assert_eq!(nvidia(&found).map(|card| card.name.as_str()), Some("NVIDIA graphics card (10de:2c02)"));
        assert!(drm_cards(&drm.join("none")).is_empty());
        std::fs::remove_dir_all(&drm).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn this_machines_cards_by_dxgi() {
        // Whatever this machine has: named, no software adapter, the memory a card has.
        let found = dxgi::cards();
        for (at, card) in found.iter().enumerate() {
            assert!(!card.name.is_empty() && !card.name.contains("Basic Render"), "{card:?}");
            assert!(!found[..at].contains(card), "each card once: {found:?}");
        }
        eprintln!("{found:?}");
    }
}
