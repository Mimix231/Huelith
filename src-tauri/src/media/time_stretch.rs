//! Stereo waveform-similarity overlap-add on the mixer's 48 kHz clock.
//! Grain centers follow the authored source map independently of the alignment
//! corrections, so a speed ramp cannot accumulate audio/video drift.

const HOP: usize = 720;
const SEARCH: u64 = 288;
const GRAIN: usize = HOP * 2;
const ATTACK_WINDOW:usize=48;

fn energy([left,right]:[f32;2])->f32{(left*left+right*right)*0.5}

fn attack(slice:&[[f32;2]])->Option<usize>{
    let mut previous=0.;
    let mut strongest=0.012;
    let mut at=None;
    for (i,window) in slice.chunks_exact(ATTACK_WINDOW).enumerate(){
        let level=window.iter().step_by(4).map(|&sample|energy(sample)).sum::<f32>()/(ATTACK_WINDOW/4) as f32;
        let rise=level-previous*2.5;
        if i>0&&rise>strongest{strongest=rise;at=Some(i*ATTACK_WINDOW);}
        previous=level;
    }
    at
}

fn blend_at(index:usize,old_attack:Option<usize>,new_attack:Option<usize>)->f32{
    // Let an attack belong to one grain instead of fading in a second copy.
    // Finish the crossfade just before the chosen transient when possible.
    let end=match (old_attack,new_attack){
        (Some(old),Some(new)) if old.abs_diff(new)<=ATTACK_WINDOW=>HOP,
        (old,Some(new))=>old.map_or(new,|old|old.min(new)).max(ATTACK_WINDOW),
        (Some(_),None)=>HOP,
        _=>HOP,
    };
    let start=if new_attack.is_some()&&end!=HOP{end.saturating_sub(ATTACK_WINDOW*2)}else{0};
    let t=(index.saturating_sub(start) as f32/(end-start) as f32).min(1.);
    t*t*(3.-2.*t)
}

#[derive(Default)]
pub(super) struct TimeStretch {
    epoch: Option<u64>,
    cache_start: u64,
    source: Vec<[f32; 2]>,
    grain: Vec<[f32; 2]>,
    output: Vec<[f32; 2]>,
}

impl TimeStretch {
    pub(super) fn sample<E>(
        &mut self,
        frame: u64,
        bounds: (u64, u64),
        position: impl FnOnce(u64) -> u64,
        mut read: impl FnMut(u64) -> Result<[f32; 2], E>,
    ) -> Result<[f32; 2], E> {
        let hop = frame / HOP as u64;
        if self.epoch != Some(hop) {
            let consecutive = self.epoch.is_some_and(|previous| previous + 1 == hop);
            let (first, last) = bounds;
            let last_start = last.saturating_sub(GRAIN as u64).max(first);
            let nominal = position(hop * HOP as u64).clamp(first, last_start);
            let begin = nominal.saturating_sub(SEARCH).max(first);
            let end = (nominal + SEARCH).min(last_start);
            let needed = (end - begin) as usize + GRAIN;
            if begin >= self.cache_start && begin < self.cache_start + self.source.len() as u64 {
                self.source.drain(..(begin - self.cache_start) as usize);
            } else {
                self.source.clear();
            }
            self.cache_start = begin;
            for index in self.source.len()..needed {
                let at = begin + index as u64;
                self.source.push(if at < last { read(at)? } else { [0.; 2] });
            }

            let center = (nominal - begin) as usize;
            let selected = if consecutive && attack(&self.source[center..center+HOP]).is_none() {
                align(&self.grain[HOP..], &self.source, center, (end - begin) as usize)
            } else {
                center
            };
            let next = &self.source[selected..selected + GRAIN];
            self.output.resize(HOP, [0.; 2]);
            let old_attack=consecutive.then(||attack(&self.grain[HOP..])).flatten();
            let new_attack=attack(&next[..HOP]);
            for i in 0..HOP {
                let [left, right] = next[i];
                self.output[i] = if consecutive {
                    let blend=blend_at(i,old_attack,new_attack);
                    let [a, b] = self.grain[HOP + i];
                    [a + (left - a) * blend, b + (right - b) * blend]
                } else {
                    [left, right]
                };
            }
            self.grain.clear();
            self.grain.extend_from_slice(next);
            self.epoch = Some(hop);
        }
        Ok(self.output[frame as usize % HOP])
    }
}

// Choose one recorded attack per 50 ms interval. Analyze at 4 kHz using a
// separate forward-only reader, then play the chosen excerpt at its own rate.
const ACCENT_BLOCK:usize=2400;
const ACCENT_TAIL:usize=1440;
const ACCENT_SCAN:u64=12;
const ACCENT_BIN:u64=192;

#[derive(Default)]
pub(super) struct GameplayAccents {
    epoch:Option<u64>,
    output:Vec<[f32;2]>,
    previous_level:f32,
    last_hit:Option<u64>,
    read_until:u64,
}

impl GameplayAccents{
    pub(super) fn sample<E>(&mut self,frame:u64,bounds:(u64,u64),position:impl Fn(u64)->u64,
        mut scan:impl FnMut(u64)->Result<[f32;2],E>,mut read:impl FnMut(u64)->Result<[f32;2],E>)->Result<[f32;2],E>{
        let epoch=frame/ACCENT_BLOCK as u64;
        if self.epoch!=Some(epoch){
            let consecutive=self.epoch.is_some_and(|last|last+1==epoch);
            self.output.resize(ACCENT_BLOCK+ACCENT_TAIL,[0.;2]);
            if consecutive{
                self.output.copy_within(ACCENT_BLOCK..ACCENT_BLOCK+ACCENT_TAIL,0);
                self.output[ACCENT_TAIL..].fill([0.;2]);
            }else{
                self.output.fill([0.;2]);self.previous_level=0.;self.last_hit=None;self.read_until=0;
            }
            let first=epoch*ACCENT_BLOCK as u64;
            let end=first+ACCENT_BLOCK as u64;
            let lo=position(first).clamp(bounds.0,bounds.1);
            let hi=position(end).clamp(lo,bounds.1);
            let mut cursor=lo;
            let mut best=0.0025;
            let mut selected=None;
            while cursor<hi {
                let stop=(cursor+ACCENT_BIN).min(hi);
                let mut sum=0.;
                let mut count=0;
                let mut attack_start=cursor;
                let mut highest=0.;
                for at in (cursor..stop).step_by(ACCENT_SCAN as usize){
                    let level=energy(scan(at)?);
                    sum+=level;count+=1;
                    if level>highest{highest=level;attack_start=at;}
                }
                let level=sum/count as f32;
                let score=level-self.previous_level*1.6;
                self.previous_level=level;
                if score>best {
                    // This window's maximum marks the attack; map it onto
                    // the output clock without modifying the speed curve.
                    let (mut a,mut b)=(first,end);
                    while b-a>1{let m=(a+b)/2;if position(m)<attack_start{a=m;}else{b=m;}}
                    let start=attack_start.saturating_sub(48).max(lo);
                    if start>=self.read_until&&self.last_hit.is_none_or(|last|a>=last+ACCENT_TAIL as u64){
                        best=score;selected=Some((a,start));
                    }
                }
                cursor=stop;
            }
            if let Some((clock,start))=selected{
                let offset=(clock-first) as usize;
                let length=(bounds.1-start).min(ACCENT_TAIL as u64) as usize;
                for i in 0..length{
                    let sample=read(start+i as u64)?;
                    let edge=(i as f32/32.).min(1.)*((length-i-1) as f32/480.).min(1.);
                    self.output[offset+i]=[sample[0]*edge,sample[1]*edge];
                }
                self.last_hit=Some(clock);
                self.read_until=start+length as u64;
            }
            self.epoch=Some(epoch);
        }
        Ok(self.output[(frame%ACCENT_BLOCK as u64) as usize])
    }
}

fn align(reference: &[[f32; 2]], input: &[[f32; 2]], center: usize, last: usize) -> usize {
    let energy: f32 = reference.iter().step_by(8).map(|[l, r]| l * l + r * r).sum();
    if energy < 1e-6 {
        return center;
    }
    let score = |offset: usize| {
        let mut correlation = 0.;
        let mut candidate_energy = 0.;
        for i in (0..reference.len()).step_by(8) {
            let [a, b] = reference[i];
            let [l, r] = input[offset + i];
            correlation += a * l + b * r;
            candidate_energy += l * l + r * r;
        }
        correlation / (energy * candidate_energy + 1e-12).sqrt()
            - 0.025 * offset.abs_diff(center) as f32 / SEARCH as f32
    };
    let mut best = center;
    let mut best_score = score(center);
    for offset in (0..=last).step_by(8) {
        let value = score(offset);
        if value > best_score {
            (best, best_score) = (offset, value);
        }
    }
    for offset in best.saturating_sub(7)..=(best + 7).min(last) {
        let value = score(offset);
        if value > best_score {
            (best, best_score) = (offset, value);
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::{GameplayAccents,TimeStretch};

    #[test]
    fn keeps_tone_pitch_with_forward_ramps_and_extreme_speed() {
        for ratio in [0.25, 2., 100.] {
            let mut stretch = TimeStretch::default();
            let output = (0..48_000).map(|frame| {
                stretch.sample(frame, (0, 5_400_000),
                    |i| (i as f64 * ratio + 0.1 * i as f64 * i as f64 / 48_000.) as u64,
                    |source| {
                        let tone = (source as f64 * std::f64::consts::TAU * 440. / 48_000.).sin() as f32;
                        Ok::<_, ()>([tone, -tone])
                    }).unwrap()[0]
            }).collect::<Vec<_>>();
            let cycles = output[4800..43200].windows(2).filter(|pair| pair[0] < 0. && pair[1] >= 0.).count();
            assert!((cycles as f32 / 0.8 - 440.).abs() < 8., "{ratio}× produced {cycles} cycles");
        }
    }

    #[test]
    fn gameplay_accents_keep_stereo_attacks_on_the_speed_map(){
        let hits=[13440u64,36000,70080,92016];
        let source=|at:u64| {
            let hit=hits.iter().any(|&begin|at>=begin&&at<begin+192);
            Ok::<_,()>(if hit{[0.8,-0.4]}else{[0.02,0.02]})
        };
        let mut renderer=GameplayAccents::default();
        let out:Vec<_>=(0..24000).map(|i|renderer.sample(i,(0,96000),|i|i*4,source,source).unwrap()).collect();
        for at in hits {
            let expected=(at/4) as usize;
            let peak=out[expected.saturating_sub(100)..expected+180].iter().find(|frame|frame[0]>0.7).unwrap();
            assert!((peak[1]+peak[0]*0.5).abs()<0.0001);
        }
        assert!(out[10500..16000].iter().all(|sample|*sample==[0.;2]));
        assert!(out.iter().all(|frame|frame[0].abs()<=0.8&&frame[1].abs()<=0.4));
    }
}
