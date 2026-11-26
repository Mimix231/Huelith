const RADIUS=20;
const DIRECTIONS=[[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]] as const;
const STEPS=[1,2,4,7,12,20];
const clamp=(value:number)=>Math.max(0,Math.min(1,value));

/** Project an uncertain pixel onto nearby foreground/background color pairs.
 * The trimap stays intact where colors are ambiguous or no local pair exists. */
export function refineMatte(alpha:Uint8ClampedArray,guide:ImageData,coverage?:Uint8ClampedArray){
  const {width,height,data}=guide;
  const result=alpha.slice();
  const foreground=new Int32Array(8),background=new Int32Array(8);
  const fgDistance=new Uint8Array(8),bgDistance=new Uint8Array(8);
  for(let index=0;index<alpha.length;index++){
    const prior=alpha[index]/255,pixel=index*4;
    const weight=coverage?coverage[pixel+3]/255:1;
    if(!weight||!data[pixel+3]||prior>=.985||!coverage&&prior<.008)continue;
    const x=index%width,y=Math.floor(index/width);
    let nf=0,nb=0;
    for(const [dx,dy] of DIRECTIONS){
      let foundForeground=false,foundBackground=false;
      for(const distance of STEPS){
        const sx=x+dx*distance,sy=y+dy*distance;
        if(sx<0||sy<0||sx>=width||sy>=height)break;
        const sample=sy*width+sx;
        if(data[sample*4+3]<220)continue;
        if(!foundForeground&&alpha[sample]>=235){foreground[nf]=sample*4;fgDistance[nf++]=distance;foundForeground=true;}
        if(!foundBackground&&alpha[sample]<=12){background[nb]=sample*4;bgDistance[nb++]=distance;foundBackground=true;}
        if(foundForeground&&foundBackground)break;
      }
    }
    let best=Infinity,value=prior,confidence=0;
    for(let f=0;f<nf;f++)for(let b=0;b<nb;b++){
      const a=foreground[f],z=background[b];
      const dr=data[a]-data[z],dg=data[a+1]-data[z+1],db=data[a+2]-data[z+2];
      const length=dr*dr+dg*dg+db*db;
      if(length<676)continue;
      const r=data[pixel]-data[z],g=data[pixel+1]-data[z+1],blue=data[pixel+2]-data[z+2];
      const fraction=clamp((r*dr+g*dg+blue*db)/length);
      const error=(r-dr*fraction)**2+(g-dg*fraction)**2+(blue-db*fraction)**2;
      const cost=error+2*(fgDistance[f]**2+bgDistance[b]**2)+140*(prior-fraction)**2;
      if(cost>=best)continue;
      best=cost;value=fraction;
      confidence=clamp(1-error/520)*clamp((length-676)/2500);
    }
    if(prior<.025&&value<.14)continue;
    result[index]=255*(prior+(value-prior)*confidence*weight*(coverage?1:.8));
  }
  return result;
}

/** Refine in padded tiles to keep the working set independent of image size. */
export async function refineDetectedMatte(image:HTMLImageElement,alpha:Uint8ClampedArray,signal:AbortSignal){
  const {naturalWidth:width,naturalHeight:height}=image;
  const output=alpha.slice(),size=384;
  const canvas=document.createElement('canvas');canvas.width=canvas.height=size+RADIUS*2;
  const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
  let lastYield=performance.now();
  for(let top=0;top<height;top+=size)for(let left=0;left<width;left+=size){
    signal.throwIfAborted();
    const x=Math.max(0,left-RADIUS),y=Math.max(0,top-RADIUS);
    const right=Math.min(width,left+size),bottom=Math.min(height,top+size);
    const w=Math.min(width,right+RADIUS)-x,h=Math.min(height,bottom+RADIUS)-y;
    const tile=new Uint8ClampedArray(w*h);
    for(let row=0;row<h;row++)tile.set(alpha.subarray((row+y)*width+x,(row+y)*width+x+w),row*w);
    if(!tile.some(value=>value>=2&&value<251))continue;
    ctx.clearRect(0,0,w,h);ctx.drawImage(image,x,y,w,h,0,0,w,h);
    const refined=refineMatte(tile,ctx.getImageData(0,0,w,h));
    for(let row=top;row<bottom;row++){
      const first=(row-y)*w+left-x;
      output.set(refined.subarray(first,first+right-left),row*width+left);
    }
    if(performance.now()-lastYield>14){await new Promise<void>(resolve=>setTimeout(resolve,0));lastYield=performance.now();}
  }
  return output;
}

/** Reduce color from the measured background only on translucent boundaries.
 * The original source remains available below the editable matte. */
export function drawMattedCutout(ctx:CanvasRenderingContext2D,image:CanvasImageSource,mask:CanvasImageSource,
  width:number,height:number,removeSpill=false){
  ctx.drawImage(image,0,0,width,height);
  if(removeSpill){
    const maskCanvas=document.createElement('canvas');maskCanvas.width=width;maskCanvas.height=height;
    const coverage=maskCanvas.getContext('2d',{willReadFrequently:true})!;
    coverage.drawImage(mask,0,0,width,height);
    const pixels=ctx.getImageData(0,0,width,height),alpha=coverage.getImageData(0,0,width,height).data;
    const colors=pixels.data;
    for(let p=0;p<colors.length;p+=4){
      const a=alpha[p+3]/255;
      if(a<=.035||a>=.995||!colors[p+3])continue;
      const x=(p/4)%width,y=Math.floor(p/4/width);
      let r=0,g=0,b=0,sum=0;
      for(const [dx,dy] of DIRECTIONS)for(const distance of STEPS){
        const sx=x+dx*distance,sy=y+dy*distance;
        if(sx<0||sy<0||sx>=width||sy>=height)break;
        const sample=(sy*width+sx)*4;
        if(alpha[sample+3]>12||colors[sample+3]<220)continue;
        const weight=1/distance;
        r+=colors[sample]*weight;g+=colors[sample+1]*weight;b+=colors[sample+2]*weight;sum+=weight;
        break;
      }
      if(sum){
        const strength=.8*Math.min(1,a/.24);
        const remove=(value:number,back:number)=>value+strength*(255*clamp((value-(1-a)*back/sum)/(255*a))-value);
        colors[p]=remove(colors[p],r);colors[p+1]=remove(colors[p+1],g);colors[p+2]=remove(colors[p+2],b);
      }
    }
    ctx.putImageData(pixels,0,0);
  }
  ctx.save();ctx.globalCompositeOperation='destination-in';ctx.drawImage(mask,0,0,width,height);ctx.restore();
}
