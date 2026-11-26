import {invoke,isTauri} from '@tauri-apps/api/core';
import {projectForegroundLogits} from './birefnet-matte';
import type {NormalizedBox} from '../subject-segmentation';

type Device='webgpu'|'wasm';
type CutoutRequest={subject?:NormalizedBox;signal?:AbortSignal};
const MODEL='birefnet';
const MODEL_SIZE=1024;
let preferredDevice:Device|undefined;
let session:Promise<Awaited<ReturnType<typeof openModel>>>|undefined;
let queue:Promise<unknown>=Promise.resolve();

async function openModel(device:Device,status:(text:string)=>void){
  status('Checking bundled full BiRefNet model');
  const modelRoot='/models/';
  let response:Response;
  try{response=await fetch(`${modelRoot}${MODEL}/config.json`,{cache:'no-store'});}
  catch{throw Error('Cannot access the bundled BiRefNet configuration. You can still refine the mask by hand.');}
  if(!response.ok)throw Error(`BiRefNet configuration missing (${response.status}). Check the model resources.`);
  const rawConfig=await response.text();
  if(!rawConfig.trimStart().startsWith('{'))throw Error('BiRefNet received an HTML page. Check the model resource path.');
  const config=JSON.parse(rawConfig) as {model_type?:string};
  if(config.model_type!=='birefnet')throw Error('The bundled configuration is not for full BiRefNet.');

  const {AutoModel,AutoProcessor,RawImage,env}=await import('@huggingface/transformers');
  env.allowRemoteModels=false;
  env.allowLocalModels=true;
  env.localModelPath=modelRoot;
  env.useBrowserCache=false;
  const wasmBackend=env.backends.onnx.wasm;
  if(wasmBackend)wasmBackend.wasmPaths='/models/runtime/';
  const processor=await AutoProcessor.from_pretrained(MODEL,{local_files_only:true});
  status(`Loading BiRefNet · ${device==='webgpu'?'graphics acceleration':'CPU'}`);
  const model=await AutoModel.from_pretrained(MODEL,{dtype:'fp32',device,local_files_only:true});
  return {model,processor,RawImage};
}

function loadModel(device:Device,status:(text:string)=>void){
  session??=openModel(device,status).catch(cause=>{session=undefined;throw cause;});
  return session;
}

function cropBounds(width:number,height:number,box:NormalizedBox|undefined){
  if(!box)return {left:0,top:0,width,height};
  if(![box.x,box.y,box.width,box.height].every(Number.isFinite)||box.width<=0||box.height<=0)
    throw Error('Draw a box around the subject.');
  const marginX=Math.max(.018,box.width*.16),marginY=Math.max(.018,box.height*.16);
  const left=Math.max(0,Math.floor((box.x-marginX)*width)),top=Math.max(0,Math.floor((box.y-marginY)*height));
  const right=Math.min(width,Math.ceil((box.x+box.width+marginX)*width));
  const bottom=Math.min(height,Math.ceil((box.y+box.height+marginY)*height));
  if(right-left<2||bottom-top<2)throw Error('The subject area is too small.');
  return {left,top,width:right-left,height:bottom-top};
}

async function predict(input:HTMLCanvasElement,device:Device,status:(text:string)=>void,signal?:AbortSignal){
  const {model,processor,RawImage}=await loadModel(device,status);
  signal?.throwIfAborted();
  const {pixel_values}=await processor(RawImage.fromCanvas(input));
  try{
    status('Finding the foreground subject');
    const output=await model({input_image:pixel_values});
    try{
      signal?.throwIfAborted();
      const tensor=output.output_image;
      if(!tensor||tensor.dims.at(-1)!==MODEL_SIZE||tensor.dims.at(-2)!==MODEL_SIZE||tensor.data.length!==MODEL_SIZE**2)
        throw Error('BiRefNet returned no foreground mask.');
      return Float32Array.from(tensor.data as ArrayLike<number>);
    }finally{output.output_image?.dispose();}
  }finally{pixel_values.dispose();}
}

export function runBirefnetCutout(image:HTMLImageElement,status:(text:string)=>void=()=>{},request:CutoutRequest={}){
  const pending=queue.then(async()=>{
    const {signal,subject}=request;
    signal?.throwIfAborted();
    const width=image.naturalWidth,height=image.naturalHeight;
    if(!width||!height||width*height>64_000_000)throw Error('BiRefNet supports images up to 64 megapixels.');
    // The input canvas matches the bundled processor's expected RGB grid.
    // It also supplies the color guide for projecting logits onto source edges.
    const area=cropBounds(width,height,subject);
    let input:HTMLCanvasElement|undefined;
    const inputCanvas=()=>{
      if(input)return input;
      input=document.createElement('canvas');input.width=input.height=MODEL_SIZE;
      const ctx=input.getContext('2d',{willReadFrequently:true})!;
      ctx.imageSmoothingQuality='high';
      ctx.drawImage(image,area.left,area.top,area.width,area.height,0,0,MODEL_SIZE,MODEL_SIZE);
      return input;
    };
    const readGuide=()=>inputCanvas().getContext('2d')!.getImageData(0,0,MODEL_SIZE,MODEL_SIZE);
    let logits:Float32Array;
    let guide:ImageData|undefined;
    if(isTauri()&&/Windows/i.test(navigator.userAgent)){
      status('Running full BiRefNet on your PC');
      guide=readGuide();
      logits=new Float32Array(await invoke<ArrayBuffer>('birefnet_predict',guide.data.buffer));
    }else{
      let device=preferredDevice??(typeof navigator!=='undefined'&&'gpu' in navigator?'webgpu':'wasm');
      // The browser checks the bundled resource before preparing the image.
      try{await loadModel(device,status);logits=await predict(inputCanvas(),device,status,signal);}
      catch(cause){
        signal?.throwIfAborted();
        if(device!=='webgpu')throw cause;
        const unusable=await session;session=undefined;
        await unusable?.model.dispose();
        device='wasm';preferredDevice=device;
        logits=await predict(inputCanvas(),device,status,signal);
      }
      preferredDevice=device;
    }
    signal?.throwIfAborted();
    status('Refining edges at image resolution');
    const source=document.createElement('canvas');source.width=area.width;source.height=area.height;
    const ctx=source.getContext('2d',{willReadFrequently:true})!;
    ctx.drawImage(image,-area.left,-area.top);
    const mask=projectForegroundLogits(logits,MODEL_SIZE,MODEL_SIZE,guide??readGuide(),ctx.getImageData(0,0,area.width,area.height));
    if(!subject)return mask;
    const fullMask=new Uint8ClampedArray(width*height);
    for(let row=0;row<area.height;row++)fullMask.set(mask.subarray(row*area.width,(row+1)*area.width),(row+area.top)*width+area.left);
    return fullMask;
  });
  queue=pending.catch(()=>{});
  return pending;
}
