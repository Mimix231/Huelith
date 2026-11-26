/** Direct PCM microphone capture. AudioWorklet buffers in 4096-frame chunks
 * instead of MediaRecorder's potentially lossy WebM/Opus intermediates.
 * Input is NOT monitored to speakers, preventing accidental feedback.
 */
import { encodeMusicWav } from './wav-export';
export const MAX_RECORD_SECONDS = 10*60;
export interface MusicMicrophoneRecording {
  readonly startedAt: number;
  readonly sampleRate: number;
  stop():Promise<Uint8Array>;
  cancel():void;
}
const recorderModule = `
class HuelithPcmRecorder extends AudioWorkletProcessor {
  constructor(){super();this.l=new Float32Array(4096);this.r=new Float32Array(4096);this.count=0;this.port.onmessage=event=>{
    if(event.data==='flush'){this.flush();this.port.postMessage({type:'flushed'});}
  };}
  flush(){if(!this.count)return;
    const l=this.l.slice(0,this.count),r=this.r.slice(0,this.count);
    this.port.postMessage({type:'chunk',left:l.buffer,right:r.buffer},[l.buffer,r.buffer]);
    this.count=0;
  }
  process(inputs){const source=inputs[0];if(!source||!source.length)return true;
    const left=source[0],right=source[1]||left;
    let offset=0;
    while(offset<left.length){
      const take=Math.min(4096-this.count,left.length-offset);
      this.l.set(left.subarray(offset,offset+take),this.count);
      this.r.set(right.subarray(offset,offset+take),this.count);
      this.count+=take;offset+=take;
      if(this.count===4096)this.flush();
    }
    return true;
  }
}
registerProcessor('huelith-pcm-recorder',HuelithPcmRecorder);`;
// AudioWorkletProcessor names are unique per AudioContext. Registering the same
// processor again on the second take throws NotSupportedError in WebView2.
// Cache only the module registration, not a recorder node or input stream.
const workletRegistrations = new WeakMap<AudioContext, Promise<void>>();
async function ensureRecorderWorklet(context:AudioContext):Promise<void>{
  const existing=workletRegistrations.get(context);
  if(existing){await existing;return;}
  const registration=(async()=>{
    const url=URL.createObjectURL(new Blob([recorderModule],{type:'text/javascript'}));
    try{await context.audioWorklet.addModule(url);}
    finally{URL.revokeObjectURL(url);}
  })();
  workletRegistrations.set(context,registration);
  try{await registration;}
  catch(error){workletRegistrations.delete(context);throw error;}
}
export async function startMicrophoneRecording(context:AudioContext):Promise<MusicMicrophoneRecording>{
  if(!navigator.mediaDevices?.getUserMedia)throw new Error('Microphone recording requires a secure context and microphone permission.');
  if(!context.audioWorklet)throw new Error('This WebView does not support lossless AudioWorklet microphone recording.');
  const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false},video:false});
  let source:MediaStreamAudioSourceNode|null=null,node:AudioWorkletNode|null=null,silence:GainNode|null=null;
  try{
    if(context.state==='suspended')await context.resume();
    await ensureRecorderWorklet(context);
    source=context.createMediaStreamSource(stream);
    node=new AudioWorkletNode(context,'huelith-pcm-recorder',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2]});
    silence=context.createGain();silence.gain.value=0;
  }catch(error){stream.getTracks().forEach(track=>track.stop());try{source?.disconnect();node?.disconnect();silence?.disconnect();}catch{/*setup error*/}throw error;}
  const channels:[Float32Array[],Float32Array[]]=[[],[]];
  let totalFrames=0,finished=false;
  const capture=node!;
  const cleanup=()=>{
    try{source?.disconnect();capture.disconnect();silence?.disconnect();capture.port.close();}catch{/*already disposed*/}
    stream.getTracks().forEach(track=>track.stop());
  };
  capture.port.onmessage=event=>{
    if(event.data?.type!=='chunk'||finished)return;
    const left=new Float32Array(event.data.left),right=new Float32Array(event.data.right);
    if(left.length!==right.length)return;
    if(totalFrames+left.length>MAX_RECORD_SECONDS*context.sampleRate)return;
    channels[0].push(left);channels[1].push(right);totalFrames+=left.length;
  };
  // Connect only after installing the port listener, so the first PCM chunk
  // cannot disappear while the browser is finishing the capture setup.
  try{source!.connect(capture);capture.connect(silence!);silence!.connect(context.destination);}
  catch(error){finished=true;cleanup();throw error;}
  return {
    startedAt:performance.now(),sampleRate:context.sampleRate,
    async stop(){
      if(finished)throw new Error('This recording has already finished.');
      // Flush the partially filled final worklet buffer before disconnecting.
      try {
        await new Promise<void>((resolve,reject)=>{
          const previous=capture.port.onmessage;
          const timeout=setTimeout(()=>reject(new Error('Audio recorder did not flush its final samples. Try recording again.')),2000);
          capture.port.onmessage=event=>{
            if(event.data?.type==='flushed'){clearTimeout(timeout);resolve();return;}
            previous?.call(capture.port,event);
          };
          capture.port.postMessage('flush');
        });
      } finally {finished=true;cleanup();}
      if(!totalFrames)throw new Error('No microphone samples were captured. Check input permissions and device selection.');
      const buffer=context.createBuffer(2,totalFrames,context.sampleRate);
      for(let channel=0;channel<2;channel++){
        const output=buffer.getChannelData(channel);let position=0;
        for(const chunk of channels[channel]){output.set(chunk,position);position+=chunk.length;}
      }
      return encodeMusicWav(buffer,16);
    },
    cancel(){if(finished)return;finished=true;cleanup();channels[0].length=0;channels[1].length=0;},
  };
}
