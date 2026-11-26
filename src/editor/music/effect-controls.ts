/** UI-facing parameter metadata. The Web Audio mixer owns the corresponding DSP.
 * Fixed numeric ranges match the version-1 Music project validator.
 */
import type { MusicEffectParameterKey, MusicInsertType, MusicTrackEffect } from './project';
export type EffectControlSpec = { key: MusicEffectParameterKey; label: string; min: number; max: number; step: number; defaultValue: number; unit: string };
export const EFFECT_CONTROL_SPECS: Readonly<Record<MusicInsertType, readonly EffectControlSpec[]>> = {
  eq: [
    {key:'lowDb',label:'Low shelf',min:-18,max:18,step:0.5,defaultValue:0,unit:'dB'},
    {key:'midDb',label:'Presence',min:-18,max:18,step:0.5,defaultValue:2,unit:'dB'},
    {key:'highDb',label:'High shelf',min:-18,max:18,step:0.5,defaultValue:0,unit:'dB'},
    {key:'midHz',label:'Mid frequency',min:120,max:10000,step:10,defaultValue:1600,unit:'Hz'},
    {key:'midQ',label:'Mid Q',min:0.1,max:8,step:0.1,defaultValue:0.7,unit:''},
  ],
  reverb: [
    {key:'mix',label:'Wet mix',min:0,max:1,step:0.01,defaultValue:0.18,unit:''},
    {key:'decaySec',label:'Decay',min:0.25,max:4,step:0.25,defaultValue:0.9,unit:'s'},
  ],
  chorus: [
    {key:'mix',label:'Wet mix',min:0,max:1,step:0.01,defaultValue:0.25,unit:''},
    {key:'rateHz',label:'LFO rate',min:0.1,max:5,step:0.05,defaultValue:0.72,unit:'Hz'},
    {key:'depthMs',label:'Depth',min:0,max:12,step:0.5,defaultValue:5,unit:'ms'},
  ],
  delay: [
    {key:'mix',label:'Wet mix',min:0,max:1,step:0.01,defaultValue:0.24,unit:''},
    {key:'timeMs',label:'Time',min:30,max:1200,step:10,defaultValue:290,unit:'ms'},
    {key:'feedback',label:'Feedback',min:0,max:0.78,step:0.01,defaultValue:0.21,unit:''},
  ],
  compressor: [
    {key:'thresholdDb',label:'Threshold',min:-48,max:0,step:0.5,defaultValue:-20,unit:'dB'},
    {key:'ratio',label:'Ratio',min:1,max:20,step:0.5,defaultValue:3,unit:':1'},
    {key:'attackMs',label:'Attack',min:1,max:200,step:1,defaultValue:10,unit:'ms'},
    {key:'releaseMs',label:'Release',min:25,max:1000,step:5,defaultValue:220,unit:'ms'},
  ],
  limiter: [
    {key:'thresholdDb',label:'Threshold',min:-18,max:0,step:0.5,defaultValue:-3,unit:'dB'},
    {key:'releaseMs',label:'Release',min:20,max:500,step:5,defaultValue:90,unit:'ms'},
  ],
};
export function effectParameter(effect: MusicTrackEffect, key: MusicEffectParameterKey): number {
  const control = EFFECT_CONTROL_SPECS[effect.type].find(spec => spec.key === key);
  if (!control) throw Error(`Unsupported parameter ${key} for ${effect.type}`);
  return effect.params?.[key] ?? control.defaultValue;
}
export function setEffectParameter(effect: MusicTrackEffect, key: MusicEffectParameterKey, value: number): MusicTrackEffect {
  const control = EFFECT_CONTROL_SPECS[effect.type].find(spec => spec.key === key);
  if (!control || !Number.isFinite(value)) return effect;
  const clamped = Math.max(control.min,Math.min(control.max,value));
  return { ...effect, params: { ...effect.params, [key]: clamped } };
}
export function effectSummary(effect: MusicTrackEffect): string {
  if (effect.type === 'eq') return `${effectParameter(effect,'midDb') > 0 ? '+' : ''}${effectParameter(effect,'midDb')} dB mid`;
  if (effect.type === 'compressor') return `${effectParameter(effect,'thresholdDb')} dB / ${effectParameter(effect,'ratio')}:1`;
  if (effect.type === 'limiter') return `${effectParameter(effect,'thresholdDb')} dB ceiling`;
  if (effect.type === 'delay') return `${effectParameter(effect,'timeMs')} ms`;
  if (effect.type === 'chorus') return `${effectParameter(effect,'rateHz')} Hz`;
  return `${Math.round(effectParameter(effect,'mix')*100)}% wet`;
}
