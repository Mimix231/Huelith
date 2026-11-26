const HOP=720,SEARCH=288,ATTACK_WINDOW=48;
const power=(left:number,right:number)=>(left*left+right*right)*.5;

function attack(levelAt:(index:number)=>number){
  let previous=0,strongest=.012,at:number|undefined;
  for(let offset=0;offset+ATTACK_WINDOW<=HOP;offset+=ATTACK_WINDOW){
    let level=0;
    for(let i=0;i<ATTACK_WINDOW;i+=4)level+=levelAt(offset+i);
    level/=ATTACK_WINDOW/4;
    const rise=level-previous*2.5;
    if(offset>0&&rise>strongest){strongest=rise;at=offset;}
    previous=level;
  }
  return at;
}

function blendAt(index:number,oldAttack:number|undefined,newAttack:number|undefined){
  const end=newAttack!==undefined&&(oldAttack===undefined||Math.abs(oldAttack-newAttack)>ATTACK_WINDOW)
    ?Math.max(ATTACK_WINDOW,Math.min(newAttack,oldAttack??newAttack)):HOP;
  const start=newAttack!==undefined&&end!==HOP?Math.max(0,end-ATTACK_WINDOW*2):0;
  const t=Math.min(1,Math.max(0,index-start)/(end-start));
  return t*t*(3-2*t);
}

/** The browser preview mixes imported in-memory media on the same 48 kHz
 * timeline as the native overlap-add mixer. */
export class PreviewTimeStretch {
  private grain?:Float32Array;
  private output=new Float32Array(HOP*2);
  private lastHop=-2;

  sample(frame:number,first:number,last:number,position:(frame:number)=>number,channels:readonly Float32Array[]){
    const hop=Math.floor(frame/HOP);
    if(hop!==this.lastHop){
      const lastStart=Math.max(first,last-HOP*2);
      const nominal=Math.max(first,Math.min(lastStart,Math.round(position(hop*HOP))));
      const begin=Math.max(first,nominal-SEARCH),end=Math.min(lastStart,nominal+SEARCH);
      const previous=this.lastHop+1===hop?this.grain:undefined;
      let selected=nominal;
      const sourceAttack=(start:number)=>attack(i=>start+i<last
        ?power(channels[0][start+i]??0,channels[1][start+i]??0):0);
      if(previous&&sourceAttack(nominal)===undefined){
        let energy=0;
        for(let i=0;i<HOP;i+=8){const j=(HOP+i)*2;energy+=previous[j]**2+previous[j+1]**2;}
        if(energy>1e-6){
          const score=(offset:number)=>{
            let dot=0,power=0;
            for(let i=0;i<HOP;i+=8){
              const j=(HOP+i)*2,l=channels[0][offset+i]??0,r=channels[1][offset+i]??0;
              dot+=previous[j]*l+previous[j+1]*r;power+=l*l+r*r;
            }
            return dot/Math.sqrt(power*energy+1e-12)-.025*Math.abs(offset-nominal)/SEARCH;
          };
          let best=score(nominal);
          const choose=(offset:number)=>{const value=score(offset);if(value>best){best=value;selected=offset;}};
          for(let offset=begin;offset<=end;offset+=8)choose(offset);
          const low=Math.max(begin,selected-7),high=Math.min(end,selected+7);
          for(let offset=low;offset<=high;offset++)choose(offset);
        }
      }
      const oldAttack=previous?attack(i=>power(previous[(i+HOP)*2],previous[(i+HOP)*2+1])):undefined;
      const newAttack=previous?sourceAttack(selected):undefined;
      const next=new Float32Array(HOP*4);
      for(let i=0;i<HOP*2;i++){
        const at=selected+i,j=i*2;
        for(let ch=0;ch<2;ch++){
          const value=at<last?(channels[ch][at]??0):0;
          next[j+ch]=value;
          if(i<HOP){
            const blend=blendAt(i,oldAttack,newAttack),prior=previous?.[j+HOP*2+ch]??value;
            this.output[j+ch]=prior+(value-prior)*blend;
          }
        }
      }
      this.grain=next;this.lastHop=hop;
    }
    const index=(frame%HOP)*2;
    return [this.output[index],this.output[index+1]];
  }
}

const ACCENT_BLOCK=2400,ACCENT_TAIL=1440,ACCENT_SCAN=12,ACCENT_BIN=192;

/** Match the desktop mixer's streaming gameplay audio mode. */
export class PreviewGameplayAccents{
  private epoch=-2;
  private output=new Float32Array((ACCENT_BLOCK+ACCENT_TAIL)*2);
  private previousLevel=0;
  private lastHit=-Infinity;
  private readUntil=0;

  sample(frame:number,first:number,last:number,position:(frame:number)=>number,channels:readonly Float32Array[]){
    const epoch=Math.floor(frame/ACCENT_BLOCK);
    if(epoch!==this.epoch){
      if(epoch===this.epoch+1){
        this.output.copyWithin(0,ACCENT_BLOCK*2);
        this.output.fill(0,ACCENT_TAIL*2);
      }else{
        this.output.fill(0);this.previousLevel=0;this.lastHit=-Infinity;this.readUntil=0;
      }
      const start=epoch*ACCENT_BLOCK,end=start+ACCENT_BLOCK;
      const lo=Math.max(first,Math.min(last,Math.round(position(start))));
      const hi=Math.max(lo,Math.min(last,Math.round(position(end))));
      let strength=.0025;
      let selected:{clock:number;sample:number}|undefined;
      for(let cursor=lo;cursor<hi;cursor+=ACCENT_BIN){
        const stop=Math.min(cursor+ACCENT_BIN,hi);
        let sum=0,count=0,attackStart=cursor,highest=0;
        for(let at=cursor;at<stop;at+=ACCENT_SCAN){
          const level=power(channels[0][at]??0,channels[1][at]??0);
          sum+=level;count++;
          if(level>highest){highest=level;attackStart=at;}
        }
        const level=sum/count,score=level-this.previousLevel*1.6;
        this.previousLevel=level;
        if(score<=strength)continue;
        let a=start,b=end;
        while(b-a>1){
          const mid=Math.floor((a+b)/2);
          if(Math.round(position(mid))<attackStart)a=mid;
          else b=mid;
        }
        const sample=Math.max(lo,attackStart-48);
        if(a>=this.lastHit+ACCENT_TAIL&&sample>=this.readUntil){
          strength=score;selected={clock:a,sample};
        }
      }
      if(selected){
        const length=Math.min(last-selected.sample,ACCENT_TAIL);
        for(let i=0;i<length;i++){
          const j=(selected.clock-start+i)*2;
          const edge=Math.min(1,i/32)*Math.min(1,(length-i-1)/480);
          this.output[j]=(channels[0][selected.sample+i]??0)*edge;
          this.output[j+1]=(channels[1][selected.sample+i]??0)*edge;
        }
        this.lastHit=selected.clock;
        this.readUntil=selected.sample+length;
      }
      this.epoch=epoch;
    }
    const index=frame%ACCENT_BLOCK*2;
    return [this.output[index],this.output[index+1]];
  }
}
