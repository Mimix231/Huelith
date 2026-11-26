use serde::Deserialize;

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioBus {
    pub id: String,
    pub dynamics: Dynamics,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dynamics {
    #[serde(default)]
    bypass: bool,
    high_pass_hz: Option<f64>,
    compressor: Option<Compressor>,
    limiter_db: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Compressor {
    threshold_db: f64,
    ratio: f64,
    attack_ms: f64,
    release_ms: f64,
    makeup_db: f64,
}

impl Dynamics {
    pub fn valid(&self) -> bool {
        self.high_pass_hz.is_none_or(|hz| (20.0..=400.0).contains(&hz))
            && self.limiter_db.is_none_or(|db| (-24.0..=0.0).contains(&db))
            && self.compressor.as_ref().is_none_or(|settings| {
                (-48.0..=0.0).contains(&settings.threshold_db)
                    && (1.0..=20.0).contains(&settings.ratio)
                    && (1.0..=100.0).contains(&settings.attack_ms)
                    && (20.0..=1000.0).contains(&settings.release_ms)
                    && (0.0..=18.0).contains(&settings.makeup_db)
            })
    }
}

#[cfg(windows)]
mod dsp {
    use super::Dynamics;

    struct CompressorCoefficients {
        threshold: f64,
        power: f64,
        attack: f64,
        release: f64,
        makeup: f64,
    }

    pub struct TrackDynamics {
        pole: f64,
        compressor: Option<CompressorCoefficients>,
        ceiling: Option<f64>,
        limiter_release: f64,
        previous_input: [f64; 2],
        previous_output: [f64; 2],
        compressor_gain: f64,
        limiter_gain: f64,
    }

    impl TrackDynamics {
        pub fn new(settings: &Dynamics) -> Self {
            let db = |value: f64| 10f64.powf(value / 20.0);
            let pole = |milliseconds: f64| (-1000.0 / (milliseconds * 48000.0)).exp();
            let compressor = settings.compressor.as_ref().map(|settings| CompressorCoefficients {
                threshold: db(settings.threshold_db),
                power: 1.0 - 1.0 / settings.ratio,
                attack: pole(settings.attack_ms),
                release: pole(settings.release_ms),
                makeup: db(settings.makeup_db),
            });
            Self {
                pole: if settings.bypass {0.0} else {settings.high_pass_hz.map_or(0.0, |hz| (-std::f64::consts::TAU * hz / 48000.0).exp())},
                compressor: if settings.bypass {None} else {compressor},
                ceiling: if settings.bypass {None} else {settings.limiter_db.map(db)},
                limiter_release: pole(70.0),
                previous_input: [0.0; 2],
                previous_output: [0.0; 2],
                compressor_gain: 1.0,
                limiter_gain: 1.0,
            }
        }

        pub fn process(&mut self, samples: &mut [[f32; 2]]) {
            for sample in samples {
                let mut frame = sample.map(f64::from);
                if self.pole != 0.0 {
                    for (channel, value) in frame.iter_mut().enumerate() {
                        let input = *value;
                        *value = self.pole * (self.previous_output[channel] + input - self.previous_input[channel]);
                        self.previous_input[channel] = input;
                        self.previous_output[channel] = *value;
                    }
                }
                if let Some(settings) = &self.compressor {
                    let peak = frame[0].abs().max(frame[1].abs());
                    let target = if peak > settings.threshold { (settings.threshold / peak).powf(settings.power) } else { 1.0 };
                    let settle = if target < self.compressor_gain { settings.attack } else { settings.release };
                    self.compressor_gain = target + (self.compressor_gain - target) * settle;
                    for value in &mut frame { *value *= self.compressor_gain * settings.makeup; }
                }
                if let Some(ceiling) = self.ceiling {
                    let peak = frame[0].abs().max(frame[1].abs());
                    let limit = if peak > ceiling { ceiling / peak } else { 1.0 };
                    self.limiter_gain = limit.min(1.0 + (self.limiter_gain - 1.0) * self.limiter_release);
                    for value in &mut frame { *value *= self.limiter_gain; }
                }
                *sample = frame.map(|value| value as f32);
            }
        }

        pub fn advance_silence(&mut self, samples: u64) {
            self.previous_input = [0.0; 2];
            self.previous_output = [0.0; 2];
            if let Some(settings) = &self.compressor {
                self.compressor_gain = 1.0 + (self.compressor_gain - 1.0) * settings.release.powf(samples as f64);
            }
            self.limiter_gain = 1.0 + (self.limiter_gain - 1.0) * self.limiter_release.powf(samples as f64);
        }
    }
}

#[cfg(windows)]
pub use dsp::TrackDynamics;
