export function matteToRgba(alpha:ArrayLike<number>):Uint8ClampedArray<ArrayBuffer> {
  const rgba=new Uint8ClampedArray(alpha.length*4);
  for(let i=0;i<alpha.length;i++){rgba[i*4]=rgba[i*4+1]=rgba[i*4+2]=255;rgba[i*4+3]=alpha[i];}
  return rgba;
}

/** BiRefNet's positive logits are foreground. Color-aware sampling sharpens
 * uncertain boundaries against the original pixels without thresholding hair
 * or applying an image-position heuristic to the mask polarity. */
export function projectForegroundLogits(logits:ArrayLike<number>,mapWidth:number,mapHeight:number,guide:ImageData,source:ImageData){
  const {width,height,data}=source;
  if(!Number.isInteger(mapWidth)||!Number.isInteger(mapHeight)||mapWidth<1||mapHeight<1||
    logits.length!==mapWidth*mapHeight||guide.width!==mapWidth||guide.height!==mapHeight)
    throw Error('BiRefNet returned invalid foreground dimensions.');
  const probabilities=Float32Array.from(logits,value=>{
    if(!Number.isFinite(value))throw Error('BiRefNet returned invalid foreground values.');
    return 1/(1+Math.exp(-value));
  });
  const matte=new Uint8ClampedArray(width*height),reference=guide.data;
  const columns=Array.from({length:width},(_,x)=>{
    const u=Math.max(0,Math.min(mapWidth-1,(x+.5)*mapWidth/width-.5)),first=Math.floor(u);
    return {first,next:Math.min(mapWidth-1,first+1),part:u-first};
  });
  let kept=0;
  for(let y=0;y<height;y++){
    const v=Math.max(0,Math.min(mapHeight-1,(y+.5)*mapHeight/height-.5)),top=Math.floor(v),partY=v-top;
    const firstRow=top*mapWidth,secondRow=Math.min(mapHeight-1,top+1)*mapWidth;
    for(let x=0;x<width;x++){
      const i=y*width+x,channel=i*4;
      // Coverage is applied to source alpha by the compositor. Applying it
      // here as well would thin already antialiased edges a second time.
      if(!data[channel+3])continue;
      const {first,next,part}=columns[x];
      const a=firstRow+first,b=firstRow+next,c=secondRow+first,d=secondRow+next;
      const p=probabilities[a],q=probabilities[b],r=probabilities[c],s=probabilities[d];
      let wa=(1-part)*(1-partY),wb=part*(1-partY),wc=(1-part)*partY,wd=part*partY;
      if(Math.max(p,q,r,s)-Math.min(p,q,r,s)>.2){
        const similarity=(index:number)=>{
          const pixel=index*4,red=data[channel]-reference[pixel],green=data[channel+1]-reference[pixel+1],blue=data[channel+2]-reference[pixel+2];
          return 1/(1+(red*red+green*green+blue*blue)/1600);
        };
        wa*=similarity(a);wb*=similarity(b);wc*=similarity(c);wd*=similarity(d);
      }
      matte[i]=255*(p*wa+q*wb+r*wc+s*wd)/(wa+wb+wc+wd);
      if(matte[i]>=128)kept++;
    }
  }
  if(!kept)throw Error('No confident subject was found. Use Select subject area to guide the mask.');
  return matte;
}
