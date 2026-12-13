//! Python's `random.Random`, draw for draw: the Mersenne Twister of CPython's `_random`, seeded
//! the way `random.seed` seeds it (version 2: a str is its UTF-8 bytes and their SHA-512 read as
//! one big number; an int its absolute value), and the few methods the engine's draws use:
//! `random()`, `getrandbits()`, `_randbelow()`, `choice()`, `randint()`. The cards, variants and
//! wildcard lists a sheet draws (wildcards.rs) must come out as the engine drew them, so the
//! same seed gives the same pictures; tests/test_expand_rust.py holds the two to one answer.

use sha2::{Digest, Sha512};

const N: usize = 624;
const M: usize = 397;

pub struct Random {
    state: [u32; N],
    index: usize,
}

impl Random {
    /// `random.Random(text)`.
    pub fn from_text(text: &str) -> Random {
        let mut bytes = text.as_bytes().to_vec();
        bytes.extend_from_slice(&Sha512::digest(text.as_bytes()));
        Random::from_big_endian(&bytes)
    }

    /// `random.Random(n)` for the non-negative whole number whose bytes these are, most
    /// significant first.
    pub fn from_big_endian(bytes: &[u8]) -> Random {
        // The number's 32-bit words, the least significant first, as many as it needs (one at least).
        let start = bytes.iter().position(|byte| *byte != 0).unwrap_or(bytes.len());
        let mut little: Vec<u8> = bytes[start..].iter().rev().copied().collect();
        while !little.len().is_multiple_of(4) {
            little.push(0);
        }
        let mut key: Vec<u32> = little.chunks(4).map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]])).collect();
        if key.is_empty() {
            key.push(0);
        }
        let mut made = Random { state: [0; N], index: N };
        made.by_array(&key);
        made
    }

    fn by_seed(&mut self, seed: u32) {
        self.state[0] = seed;
        for at in 1..N {
            let last = self.state[at - 1];
            self.state[at] = 1812433253u32.wrapping_mul(last ^ (last >> 30)).wrapping_add(at as u32);
        }
        self.index = N;
    }

    fn by_array(&mut self, key: &[u32]) {
        self.by_seed(19650218);
        let (mut i, mut j) = (1usize, 0usize);
        for _ in 0..N.max(key.len()) {
            let last = self.state[i - 1];
            self.state[i] = (self.state[i] ^ (last ^ (last >> 30)).wrapping_mul(1664525)).wrapping_add(key[j]).wrapping_add(j as u32);
            i += 1;
            j += 1;
            if i >= N {
                self.state[0] = self.state[N - 1];
                i = 1;
            }
            if j >= key.len() {
                j = 0;
            }
        }
        for _ in 0..N - 1 {
            let last = self.state[i - 1];
            self.state[i] = (self.state[i] ^ (last ^ (last >> 30)).wrapping_mul(1566083941)).wrapping_sub(i as u32);
            i += 1;
            if i >= N {
                self.state[0] = self.state[N - 1];
                i = 1;
            }
        }
        self.state[0] = 0x8000_0000;
        self.index = N;
    }

    fn word(&mut self) -> u32 {
        if self.index >= N {
            for at in 0..N {
                let both = (self.state[at] & 0x8000_0000) | (self.state[(at + 1) % N] & 0x7fff_ffff);
                let mut next = self.state[(at + M) % N] ^ (both >> 1);
                if both & 1 != 0 {
                    next ^= 0x9908_b0df;
                }
                self.state[at] = next;
            }
            self.index = 0;
        }
        let mut y = self.state[self.index];
        self.index += 1;
        y ^= y >> 11;
        y ^= (y << 7) & 0x9d2c_5680;
        y ^= (y << 15) & 0xefc6_0000;
        y ^ (y >> 18)
    }

    /// `random()`: a float in [0, 1) of 53 bits.
    pub fn random(&mut self) -> f64 {
        let (a, b) = ((self.word() >> 5) as f64, (self.word() >> 6) as f64);
        (a * 67108864.0 + b) * (1.0 / 9007199254740992.0)
    }

    /// `getrandbits(k)` for 1 <= k <= 64: the first word drawn is the least significant.
    pub fn getrandbits(&mut self, bits: u32) -> u64 {
        if bits <= 32 {
            return (self.word() >> (32 - bits)) as u64;
        }
        let low = self.word() as u64;
        let high = (self.word() >> (64 - bits)) as u64;
        low | (high << 32)
    }

    /// `_randbelow(n)` for n >= 1: bits of n's length drawn until they are below it.
    pub fn below(&mut self, n: u64) -> u64 {
        let bits = 64 - n.leading_zeros();
        loop {
            let drawn = self.getrandbits(bits);
            if drawn < n {
                return drawn;
            }
        }
    }

    /// `choice(seq)` of a list that is not empty: its index.
    pub fn choice(&mut self, length: usize) -> usize {
        self.below(length as u64) as usize
    }

    /// `randint(low, high)` for low <= high.
    pub fn randint(&mut self, low: u64, high: u64) -> u64 {
        low + self.below(high - low + 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn as_python_draws() {
        // Python 3.12: r = random.Random("5|0"); r.random(), r.getrandbits(1), r.randint(1, 3),
        // r.choice(range(7)), r.getrandbits(40).
        let mut rng = Random::from_text("5|0");
        assert_eq!(rng.random(), 0.878482900587365);
        assert_eq!(rng.getrandbits(1), 0);
        assert_eq!(rng.randint(1, 3), 3);
        assert_eq!(rng.choice(7), 4);
        assert_eq!(rng.getrandbits(40), 123715957809);
        // random.Random(0) and random.Random(int.from_bytes(bytes(range(1, 17)), "big")).
        assert_eq!(Random::from_big_endian(&[0, 0]).random(), 0.8444218515250481);
        assert_eq!(Random::from_big_endian(&[]).random(), 0.8444218515250481);
        let counted: Vec<u8> = (1..17).collect();
        assert_eq!(Random::from_big_endian(&counted).random(), 0.7602201036114156);
    }
}
