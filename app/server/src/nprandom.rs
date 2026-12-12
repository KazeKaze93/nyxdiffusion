//! numpy's `default_rng(seed)` as Adjust draws from it (numpy 1.26): SeedSequence, PCG64, and
//! the float draws `random(dtype=float32)` and `standard_normal(dtype=float32)`, bit for bit, so
//! grain and dither are the noise the engine drew for the same seed.

use crate::ziggurat::{FI, KI, WI};

const INIT_A: u32 = 0x43b0_d7e5;
const MULT_A: u32 = 0x931e_8875;
const INIT_B: u32 = 0x8b51_f9dd;
const MULT_B: u32 = 0x58f3_8ded;
const MIX_MULT_L: u32 = 0xca01_f9dd;
const MIX_MULT_R: u32 = 0x4973_f715;
const POOL: usize = 4;
const MULTIPLIER: u128 = (2549297995355413924u128 << 64) | 4865540595714422341u128;
const NOR_R: f32 = 3.654_152_9;
const NOR_INV_R: f32 = 0.273_661_24;

fn hashmix(value: u32, hash: &mut u32) -> u32 {
    let mut value = value ^ *hash;
    *hash = hash.wrapping_mul(MULT_A);
    value = value.wrapping_mul(*hash);
    value ^ (value >> 16)
}

fn mix(x: u32, y: u32) -> u32 {
    let result = MIX_MULT_L.wrapping_mul(x).wrapping_sub(MIX_MULT_R.wrapping_mul(y));
    result ^ (result >> 16)
}

/// `SeedSequence(entropy).generate_state(4, np.uint64)` for a non-negative integer entropy.
fn seed_words(entropy: u64) -> [u64; 4] {
    let mut words = vec![(entropy & 0xffff_ffff) as u32];
    if entropy >> 32 != 0 {
        words.push((entropy >> 32) as u32);
    }
    let mut pool = [0u32; POOL];
    let mut hash = INIT_A;
    for (index, slot) in pool.iter_mut().enumerate() {
        *slot = hashmix(words.get(index).copied().unwrap_or(0), &mut hash);
    }
    for source in 0..POOL {
        for target in 0..POOL {
            if source != target {
                let mixed = hashmix(pool[source], &mut hash);
                pool[target] = mix(pool[target], mixed);
            }
        }
    }
    let mut hash = INIT_B;
    let mut state = [0u32; 8];
    for (index, slot) in state.iter_mut().enumerate() {
        let mut value = pool[index % POOL] ^ hash;
        hash = hash.wrapping_mul(MULT_B);
        value = value.wrapping_mul(hash);
        *slot = value ^ (value >> 16);
    }
    let pair = |at: usize| state[at] as u64 | ((state[at + 1] as u64) << 32);
    [pair(0), pair(2), pair(4), pair(6)]
}

/// `np.random.default_rng(seed)`: PCG64 with numpy's 32-bit buffering.
pub struct Rng {
    state: u128,
    inc: u128,
    held: Option<u32>,
}

impl Rng {
    pub fn new(seed: u64) -> Rng {
        let words = seed_words(seed);
        let initstate = ((words[0] as u128) << 64) | words[1] as u128;
        let initseq = ((words[2] as u128) << 64) | words[3] as u128;
        let mut rng = Rng { state: 0, inc: (initseq << 1) | 1, held: None };
        rng.step();
        rng.state = rng.state.wrapping_add(initstate);
        rng.step();
        rng
    }

    fn step(&mut self) {
        self.state = self.state.wrapping_mul(MULTIPLIER).wrapping_add(self.inc);
    }

    pub fn next_u64(&mut self) -> u64 {
        self.step();
        let high = (self.state >> 64) as u64;
        (high ^ self.state as u64).rotate_right((high >> 58) as u32)
    }

    pub fn next_u32(&mut self) -> u32 {
        if let Some(held) = self.held.take() {
            return held;
        }
        let next = self.next_u64();
        self.held = Some((next >> 32) as u32);
        next as u32
    }

    /// `random(dtype=np.float32)`: 0 ≤ u < 1.
    pub fn float(&mut self) -> f32 {
        (self.next_u32() >> 8) as f32 * (1.0 / 16_777_216.0)
    }

    /// `standard_normal(dtype=np.float32)`: numpy's float ziggurat.
    pub fn normal(&mut self) -> f32 {
        loop {
            let r = self.next_u32();
            let idx = (r & 0xff) as usize;
            let sign = (r >> 8) & 1;
            let rabs = (r >> 9) & 0x007f_ffff;
            let mut x = rabs as f32 * WI[idx];
            if sign == 1 {
                x = -x;
            }
            if rabs < KI[idx] {
                return x;
            }
            if idx == 0 {
                loop {
                    let xx = -NOR_INV_R * (-self.float()).ln_1p();
                    let yy = -(-self.float()).ln_1p();
                    if yy + yy > xx * xx {
                        return if (rabs >> 8) & 1 == 1 { -(NOR_R + xx) } else { NOR_R + xx };
                    }
                }
            } else if (((FI[idx - 1] - FI[idx]) * self.float() + FI[idx]) as f64) < (-0.5 * x as f64 * x as f64).exp() {
                return x;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn as_numpy_draws() {
        // np.random.default_rng(seed).bit_generator.random_raw(2), numpy 1.26.4.
        for (seed, first, second) in [
            (0u64, 0xa30f_ebcf_d9c2_825f_u64, 0x4510_bdf8_82d9_d721_u64),
            (12345, 0x3a32_b18d_b2ff_c19d, 0x5117_1315_c9e4_c4de),
            ((1 << 40) + 7, 0xd46e_9e20_34de_21aa, 0x415b_adc9_9c08_7675),
            (i64::MAX as u64, 0x2ceb_5911_6fb2_7514, 0x784d_3e7d_390d_c57c),
        ] {
            let mut rng = Rng::new(seed);
            assert_eq!((rng.next_u64(), rng.next_u64()), (first, second), "seed {seed}");
        }
        // random(5, dtype=float32) of seed 99.
        let mut rng = Rng::new(99);
        let floats: Vec<u32> = (0..5).map(|_| rng.float().to_bits()).collect();
        assert_eq!(floats, [0x3f754ae2, 0x3f018b39, 0x3f41f571, 0x3f10a9d8, 0x3e3615b8]);
        // standard_normal(200000, dtype=float32) of seed 99: the first ones, and the sum of all
        // added one by one in double, which takes in the rare paths (44 beyond the ziggurat's edge).
        let mut rng = Rng::new(99);
        let normals: Vec<f32> = (0..200_000).map(|_| rng.normal()).collect();
        assert_eq!(normals[..5].iter().map(|v| v.to_bits()).collect::<Vec<_>>(), [0x3fd1b629, 0xbfaa8d4f, 0xbf2cfbab, 0x3f3c1d72, 0x3dc0fa20]);
        let total: f64 = normals.iter().fold(0.0, |sum, value| sum + *value as f64);
        assert_eq!(total.to_bits(), 0xc0710155fc9bc044, "{total}");
    }
}
