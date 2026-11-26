const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
function load(file,imports={}){
  const compiled=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}});
  assert.equal(compiled.diagnostics?.length??0,0,file);
  const module={exports:{}};
  new Function('module','exports','require',compiled.outputText)(module,module.exports,name=>{
    if(Object.hasOwn(imports,name))return imports[name];
    throw Error(`Missing test dependency: ${name} in ${file}`);
  });
  return module.exports;
}
const model=load('src/editor/music/project.ts');
const controls=load('src/editor/music/effect-controls.ts');
const mixer=load('src/editor/music/mixer.ts');
const wav=load('src/editor/music/wav-export.ts',{'./project':model,'./mixer':mixer,'./transport':{midiEvents:()=>[]},'./soundfont-engine':{SoundFontEngine:class{}},'./soundfonts':{getSoundFontBank:()=>undefined},'./audio-assets':{prepareMusicAudioAssets:async()=>{}},'./sample-player':{MusicSamplePlayer:class{}}});
function fakeAudio(){
  const nodes=[];
  const makeParam=(initial=0)=>({value:initial,events:[],setTargetAtTime(v,t,k){this.events.push(['smooth',v,t,k]);this.value=v;},setValueAtTime(v,t){this.events.push(['set',v,t]);this.value=v;},cancelScheduledValues(t){this.events.push(['cancel',t]);},linearRampToValueAtTime(v,t){this.events.push(['ramp',v,t]);this.value=v;}});
  function add(kind){
    const node={kind,connections:[],disconnects:0,connect(to){this.connections.push(to);return to;},disconnect(){this.disconnects++;this.connections=[];},
      gain:makeParam(1),threshold:makeParam(0),ratio:makeParam(1),knee:makeParam(0),attack:makeParam(0),release:makeParam(0),
      frequency:makeParam(0),Q:makeParam(1),pan:makeParam(0),delayTime:makeParam(0),fftSize:512,normalize:false,
      start(){this.started=true;},stop(){this.stopped=true;},getByteTimeDomainData(bytes){bytes.fill(this.meterByte??128);}};
    nodes.push(node);return node;
  }
  const context={nodes,sampleRate:48000,currentTime:0,destination:add('destination'),
    createGain:()=>add('gain'),createStereoPanner:()=>add('pan'),createBiquadFilter:()=>add('biquad'),
    createDynamicsCompressor:()=>add('compressor'),createConvolver:()=>add('convolver'),
    createDelay:()=>add('delay'),createOscillator:()=>add('oscillator'),createAnalyser:()=>add('analyser'),
    createBuffer:(channels,length,rate)=>{const data=Array.from({length:channels},()=>new Float32Array(length));return {length,sampleRate:rate,numberOfChannels:channels,getChannelData:i=>data[i]};},
  };
  return context;
}
test('Round 22 schema keeps legacy music projects readable and validates new controls',()=>{
  const fresh=model.newMusicProject();
  assert.equal(model.isMusicProject(fresh),true);
  assert.equal(fresh.mastering.limiterEnabled,true);
  assert.equal(fresh.aux.reverbSeconds,1.25);
  const legacy={...fresh,mastering:undefined,aux:undefined,tracks:fresh.tracks.map(t=>({...t,effects:[{id:'legacy',type:'eq',enabled:true}],automation:{volume:[],pan:[]}}))};
  assert.equal(model.isMusicProject(legacy),true);
  const upgraded=model.ensureMusicProject(legacy);
  assert.equal(model.isMusicProject(upgraded),true);
  assert.equal(upgraded.tracks[0].effects[0].params,undefined);
  assert.deepEqual(upgraded.tracks[0].automation.sendA,[]);
  assert.equal(model.isMusicProject({...fresh,mastering:{...fresh.mastering,thresholdDb:-30}}),false);
  assert.equal(model.isMusicProject({...fresh,aux:{...fresh.aux,delayFeedback:2}}),false);
});
test('effect controls store real parameters and reject invalid numbers',()=>{
  const fx={id:'eq',type:'eq',enabled:true};
  const newFx=controls.setEffectParameter(fx,'midDb',6);
  assert.equal(controls.effectParameter(newFx,'midDb'),6);
  assert.equal(controls.effectParameter(fx,'midDb'),2);
  assert.equal(controls.setEffectParameter(newFx,'midDb',Infinity),newFx);
  assert.equal(controls.setEffectParameter(newFx,'midDb',50).params.midDb,18);
  assert.equal(model.isMusicProject({...model.newMusicProject(),tracks:[{...model.newMusicTrack('EQ'),effects:[newFx]}]}),true);
  assert.equal(model.isMusicProject({...model.newMusicProject(),tracks:[{...model.newMusicTrack('EQ'),effects:[{...newFx,params:{midDb:500}}]}]}),false);
  for(const kind of ['eq','delay','compressor','reverb','chorus','limiter'])assert.ok(controls.EFFECT_CONTROL_SPECS[kind].length>0);
});
test('EQ and compressor parameters update the active audio graph without disconnecting SF2 input',()=>{
  const ctx=fakeAudio();const project=model.newMusicProject();
  const eq={id:'eq',type:'eq',enabled:true,params:{lowDb:-3,midDb:6,highDb:2,midHz:2100,midQ:2}};
  const comp={id:'comp',type:'compressor',enabled:true,params:{thresholdDb:-27,ratio:5,attackMs:15,releaseMs:280}};
  const original={...project,tracks:[{...project.tracks[0],effects:[eq,comp]}]};
  const graph=new mixer.MusicMixer(ctx,original);
  const channel=graph.channels.get(original.tracks[0].id),input=channel.input;
  const eqNodes=channel.inserts.get('eq').nodes.filter(node=>node.kind==='biquad');
  const compNode=channel.inserts.get('comp').nodes.find(node=>node.kind==='compressor');
  assert.deepEqual(eqNodes.map(n=>n.type),['lowshelf','peaking','highshelf']);
  assert.deepEqual(eqNodes.map(n=>n.gain.value),[-3,6,2]);
  assert.equal(compNode.threshold.value,-27);
  assert.equal(compNode.ratio.value,5);
  const updated={...original,tracks:[{...original.tracks[0],effects:[{...eq,params:{...eq.params,midDb:-9}},comp]}]};
  graph.sync(updated,4);
  assert.equal(graph.inputForTrack(original.tracks[0].id),input);
  assert.equal(graph.channels.get(original.tracks[0].id).inserts.get('eq').nodes[3].gain.value,-9); // middle filter
  assert.equal(channel.nodes.some(node=>node.disconnects>0),false,'Knob changes must not rebuild the graph');
  const swapped={...original,tracks:[{...original.tracks[0],effects:[comp,eq]}]};
  graph.sync(swapped,4);
  assert.equal(graph.inputForTrack(original.tracks[0].id),input);
  assert.equal(channel.input.disconnects>0,true,'Insert reorder may rebuild while keeping input identity');
  graph.dispose();
});
test('master gain staging, limiter bypass and auxiliary changes follow authored settings',()=>{
  const ctx=fakeAudio();const p=model.newMusicProject();const graph=new mixer.MusicMixer(ctx,p);
  const next={...p,mastering:{...p.mastering,inputDb:6,outputDb:-4,thresholdDb:-8,limiterEnabled:false},
    aux:{...p.aux,reverbWet:.7,reverbSeconds:2.5,delayMs:470,delayFeedback:.45,delayWet:.55}};
  const originalInput=graph.inputForTrack(p.tracks[0].id);
  graph.sync(next,2);
  assert.equal(graph.inputForTrack(p.tracks[0].id),originalInput);
  assert.ok(Math.abs(graph.masterInputGain.gain.value-Math.pow(10,6/20))<1e-6);
  assert.ok(Math.abs(graph.masterOutput.gain.value-Math.pow(10,-4/20))<1e-6);
  assert.equal(graph.masterLimiter.threshold.value,-8);
  assert.equal(graph.limiterBypass.gain.value,1);
  assert.equal(graph.limiterWet.gain.value,0);
  assert.equal(graph.auxDelay.delayTime.value,.47);
  assert.equal(graph.auxFeedback.gain.value,.45);
  assert.equal(graph.reverb.buffer.length,Math.floor(ctx.sampleRate*2.5));
  graph.dispose();
});
test('send A/B automation affects live mixing and offline AudioParam event scheduling',()=>{
  const ctx=fakeAudio();const p=model.newMusicProject();const track={...p.tracks[0],automation:{volume:[],pan:[],sendA:[{id:'a',beat:0,value:-36},{id:'b',beat:4,value:-6}],sendB:[]}};
  const program={...p,tracks:[track]};const graph=new mixer.MusicMixer(ctx,program);
  const channel=graph.channels.get(track.id);const first=channel.sendA.gain.value;
  graph.sync(program,2);
  assert.ok(channel.sendA.gain.value>first);
  const before=channel.sendA.gain.events.length;
  graph.scheduleOfflineAutomation(0);
  assert.ok(channel.sendA.gain.events.length>before);
  assert.ok(channel.sendA.gain.events.some(e=>e[0]==='ramp'&&Math.abs(e[2]-2)<1e-6));
  graph.dispose();
});
test('RMS and sample-peak meters are based on analyser PCM data',()=>{
  const ctx=fakeAudio();const p=model.newMusicProject();const graph=new mixer.MusicMixer(ctx,p);
  graph.channels.get(p.tracks[0].id).meter.meterByte=160;
  const reading=graph.meterReading(p.tracks[0].id);
  assert.ok(Math.abs(reading.rms-.25)<.0001);
  assert.ok(Math.abs(reading.peak-.25)<.0001);
  assert.ok(Math.abs(reading.peakDb-20*Math.log10(.25))<.0001);
  assert.equal(graph.meterReading('missing').peakDb,-96);
  graph.dispose();
});
test('WAV peak-normalization gain and PCM sample encoding keep the requested ceiling',()=>{
  const src={length:4,sampleRate:48000,numberOfChannels:2,getChannelData:()=>new Float32Array([0,.2,-.5,.3])};
  const measured=wav.analyzeMusicAudio(src);
  assert.equal(measured.peak,.5);
  assert.ok(measured.rms>0);
  const gain=wav.normalizationGain(.5,-1);
  assert.ok(Math.abs(.5*gain-Math.pow(10,-1/20))<1e-10);
  const bytes=wav.encodeMusicWav(src,16,gain);
  const data=new DataView(bytes.buffer);
  assert.ok(data.getInt16(48,true)>0);
  assert.ok(data.getInt16(52,true)<0);
  assert.throws(()=>wav.normalizationGain(.5,0),/between -12 and -0.1/);
  assert.throws(()=>wav.encodeMusicWav(src,16,Infinity),/Invalid WAV gain/);
});
test('Round 22 processor provides reorder/bypass, master/aux, and real editable controls',()=>{
  const component=read('src/components/music/MixerProcessingPanel.tsx');
  const main=read('src/components/MusicWorkspace.tsx');
  for(const feature of ['onTrack({effects:next})','onAux({...aux,delayMs:value})','limiterEnabled:event.target.checked','setEffectParameter','aria-label="Resize mixer effects panel"','onGestureStart','EFFECT_CONTROL_SPECS'])
    assert.ok(component.includes(feature),`Missing processor ${feature}`);
  for(const feature of ['<MixerProcessingPanel','mastering={project.mastering ?? DEFAULT_MASTERING}','meterReading(id)','Target peak','Peak normalize','onGestureStart={beginMixerGesture}'])
    assert.ok(main.includes(feature),`Missing workspace ${feature}`);
});
test('Round 22 source modules transpile as TypeScript/TSX',()=>{
  for(const file of ['src/editor/music/project.ts','src/editor/music/mixer.ts','src/editor/music/wav-export.ts',
    'src/editor/music/effect-controls.ts','src/components/music/MixerProcessingPanel.tsx','src/components/MusicWorkspace.tsx']){
    const compiled=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}});
    assert.deepEqual((compiled.diagnostics??[]).filter(d=>d.category===ts.DiagnosticCategory.Error),[],file);
  }
});

test('Master/aux settings and effect parameters survive JSON save/reopen and normalization',()=>{
  const base=model.newMusicProject('Mix persistence');
  const custom={...base,mastering:{...base.mastering,limiterEnabled:false,inputDb:-4,normalizeWav:true,targetPeakDb:-1.4},
    aux:{...base.aux,reverbSeconds:3,delayMs:610,delayWet:.45},
    tracks:[{...base.tracks[0],effects:[{id:'eq-1',type:'eq',enabled:true,params:{lowDb:4,midDb:-5,highDb:1,midHz:4200,midQ:1.5}}],
      automation:{volume:[],pan:[],sendA:[{id:'send',beat:1,value:-12}],sendB:[]}}]};
  assert.equal(model.isMusicProject(custom),true);
  const loaded=JSON.parse(JSON.stringify(custom));
  const normalized=model.ensureMusicProject(loaded);
  assert.equal(normalized.mastering.normalizeWav,true);
  assert.equal(normalized.mastering.inputDb,-4);
  assert.equal(normalized.aux.delayMs,610);
  assert.equal(normalized.tracks[0].effects[0].params.midHz,4200);
  assert.equal(normalized.tracks[0].automation.sendA[0].value,-12);
  assert.equal(model.isMusicProject(normalized),true);
});

test('processor UI interaction can bypass, reorder, set EQ, route, and master/aux controls',()=>{
  const slots=[];let slot=0;
  const react={
    useState(initial){const i=slot++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;
      return [slots[i],next=>{slots[i]=typeof next==='function'?next(slots[i]):next;}];},
    useRef(value){const i=slot++;if(!(i in slots))slots[i]={current:value};return slots[i];},
    useEffect(){},
  };
  const jsx={jsx:(type,props)=>({type,props:props??{}}),jsxs:(type,props)=>({type,props:props??{}}),Fragment:Symbol('Fragment')};
  const icons=new Proxy({},{get:(_,name)=>name});
  const processor=load('src/components/music/MixerProcessingPanel.tsx',{
    react,'react/jsx-runtime':jsx,'@mui/icons-material':icons,
    '../../editor/music/project':model,'../../editor/music/effect-controls':controls,
  }).default;
  function walk(node,predicate,found=[]){
    if(Array.isArray(node)){node.forEach(n=>walk(n,predicate,found));return found;}
    if(!node||typeof node!=='object')return found;
    if(predicate(node))found.push(node);
    walk(node.props?.children,predicate,found);return found;
  }
  const initial=model.newMusicProject();let track=initial.tracks[0],master=initial.mastering,aux=initial.aux;
  const props={projectId:'test',track,mastering:master,aux,
    onTrack:patch=>{track={...track,...patch};},onMaster:next=>{master=next;},onAux:next=>{aux=next;}};
  const render=()=>{slot=0;return processor({...props,track,mastering:master,aux});};
  let view=render();
  let buttons=walk(view,n=>n.type==='button');
  const eqButton=buttons.find(n=>n.props.title==='Edit Three-band EQ');assert.ok(eqButton);
  eqButton.props.onClick();view=render();
  const presence=walk(view,n=>n.type==='input'&&n.props['aria-label']==='Three-band EQ Presence')[0];
  assert.ok(presence);presence.props.onChange({target:{value:'9'}});
  assert.equal(track.effects[0].params.midDb,9);
  view=render();
  const bypass=walk(view,n=>n.type==='input'&&n.props['aria-label']==='Enable Three-band EQ')[0];
  bypass.props.onChange({target:{checked:false}});
  assert.equal(track.effects[0].enabled,false);
  view=render();
  const route=walk(view,n=>n.type==='select'&&n.props['aria-label']==='Track mixer output')[0];
  route.props.onChange({target:{value:'bus-b'}});
  assert.equal(track.output,'bus-b');
  view=render();
  const masterTab=walk(view,n=>n.type==='button'&&n.props.role==='tab'&&n.props.children==='Master')[0];
  masterTab.props.onClick();view=render();
  const input=walk(view,n=>n.type==='input'&&n.props['aria-label']==='Master input trim')[0];
  assert.ok(input);input.props.onChange({target:{value:'-6'}});assert.equal(master.inputDb,-6);
  view=render();
  const limiter=walk(view,n=>n.type==='label'&&JSON.stringify(n.props.children).includes('Master limiter'))[0];
  assert.ok(limiter);walk(limiter,n=>n.type==='input'&&n.props.type==='checkbox')[0].props.onChange({target:{checked:false}});
  assert.equal(master.limiterEnabled,false);
  view=render();
  const normalize=walk(view,n=>n.type==='label'&&JSON.stringify(n.props.children).includes('Peak-normalize exported WAV'))[0];
  assert.ok(normalize);walk(normalize,n=>n.type==='input'&&n.props.type==='checkbox')[0].props.onChange({target:{checked:true}});
  assert.equal(master.normalizeWav,true);
  view=render();
  const auxTab=walk(view,n=>n.type==='button'&&n.props.role==='tab'&&n.props.children==='Aux buses')[0];
  auxTab.props.onClick();view=render();
  const delay=walk(view,n=>n.type==='input'&&n.props['aria-label']==='Aux B delay time')[0];
  assert.ok(delay);delay.props.onChange({target:{value:'420'}});assert.equal(aux.delayMs,420);
});

test('repeated mixer knob changes reuse MIDI event scheduling until mute/solo changes',()=>{
  const transportLib=load('src/editor/music/transport.ts',{'./project':model});
  const p=model.newMusicProject();
  p.tracks[0].patterns=[{id:'p',name:'Test notes',start:0,length:4,notes:[
    {id:'n1',pitch:60,beat:0,length:1,velocity:.75},{id:'n2',pitch:64,beat:1,length:1,velocity:.5},
  ]}];
  const engine={context:{currentTime:0},stopAll(){},playNote(){return 1;}};
  const transport=new transportLib.MusicTransport(engine,p);
  const original=transport.events;
  for(let i=0;i<100;i++){
    const next={...p,tracks:p.tracks.map(t=>({...t,volume:i/100,pan:i/200}))};
    transport.updateMixControls(next);
    assert.equal(transport.events,original,'Knob adjustments must not flatten MIDI patterns again');
  }
  transport.updateMixControls({...p,tracks:p.tracks.map((t,i)=>i===0?{...t,mute:true}:t)});
  assert.notEqual(transport.events,original);
  assert.equal(transport.events.length,0);
  transport.dispose();
});

test('offline WAV export calculates and reports peak-normalization gain in the full audio path',async()=>{
  const custom=load('src/editor/music/wav-export.ts',{
    './project':model,'./mixer':mixer,
    './transport':{midiEvents:p=>[{id:'one',track:p.tracks[0],pitch:60,velocity:.8,absoluteBeat:0,endBeat:1}]},
    './soundfont-engine':{SoundFontEngine:class {registerBank(){}playNote(){return 1;}dispose(){}}},
    './soundfonts':{getSoundFontBank:id=>id==='real'?{name:'Real SF2'}:undefined},
    './audio-assets':{prepareMusicAudioAssets:async()=>{}},
    './sample-player':{MusicSamplePlayer:class{scheduleOffline(){return 0}dispose(){}}},
  });
  const original=globalThis.OfflineAudioContext;
  class FakeOfflineAudio {
    constructor(channels,frames,rate){Object.assign(this,fakeAudio());this.sampleRate=rate;this.channels=channels;this.frames=frames;}
    async startRendering(){return {numberOfChannels:2,length:4,sampleRate:this.sampleRate,
      getChannelData:()=>new Float32Array([0,.25,-.5,.25])};}
  }
  globalThis.OfflineAudioContext=FakeOfflineAudio;
  try{
    const base=model.newMusicProject();
    const sf={id:'real',name:'Real.sf2',subtitle:'Imported',source:'cache://soundfont',imported:true,presetCount:1,presets:[{bank:0,preset:0,name:'Real'}]};
    const project={...base,soundfonts:[sf],mastering:{...base.mastering,normalizeWav:true,targetPeakDb:-1},
      tracks:[{...base.tracks[0],soundfont:'real'}]};
    let analysis;
    const bytes=await custom.renderMusicWav(project,{bits:16,sampleRate:48000,onAnalysis:stats=>{analysis=stats;}});
    const expected=Math.pow(10,-1/20);
    assert.ok(Math.abs(analysis.outputPeakDb-(-1))<1e-9);
    assert.ok(Math.abs(analysis.inputPeakDb-20*Math.log10(.5))<1e-9);
    assert.ok(Math.abs(analysis.appliedGainDb-20*Math.log10(expected/.5))<1e-9);
    const max=Math.abs(new DataView(bytes.buffer).getInt16(52,true));
    assert.ok(Math.abs(max/32768-expected)<.001);
  }finally{globalThis.OfflineAudioContext=original;}
});
