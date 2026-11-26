//! Native outline effects, including Hyper Outline's alpha, backdrop and edge modes.
//! Effect alpha remains straight (nonpremultiplied) until final compositing.
use serde_json::Value;
const INF:f64=1.0e14;

fn edt_line(cost:&[f64],result:&mut[f64]) {
    let n=cost.len();if n==0{return;}
    let mut sites=Vec::<usize>::with_capacity(n);
    let mut cuts=Vec::<f64>::with_capacity(n+1);
    for q in 0..n {
        let value=cost[q];if value>=INF{continue;}
        let mut cut=f64::NEG_INFINITY;
        while let Some(&p)=sites.last(){
            cut=((value+(q*q) as f64)-(cost[p]+(p*p) as f64))/(2.*(q-p) as f64);
            if cut>*cuts.last().unwrap(){break;}
            sites.pop();cuts.pop();
        }
        if sites.is_empty(){cut=f64::NEG_INFINITY;}
        sites.push(q);cuts.push(cut);
    }
    if sites.is_empty(){result.fill(INF);return;}
    let mut p=0;
    for q in 0..n {
        while p+1<cuts.len()&&cuts[p+1]<(q as f64){p+=1;}
        let delta=q as f64-sites[p] as f64;
        result[q]=delta*delta+cost[sites[p]];
    }
}
fn squared_distance(rgba:&[u8],w:usize,h:usize)->Vec<f64>{
    let mut stage=vec![INF;w*h];let mut result=vec![INF;w*h];
    let mut input=vec![INF;h.max(w)];let mut transformed=vec![INF;h.max(w)];
    for x in 0..w {
        for y in 0..h {input[y]=if rgba[(y*w+x)*4+3]>=15 {0.}else{INF};}
        edt_line(&input[..h],&mut transformed[..h]);
        for y in 0..h {stage[y*w+x]=transformed[y];}
    }
    for y in 0..h {
        input[..w].copy_from_slice(&stage[y*w..(y+1)*w]);
        edt_line(&input[..w],&mut result[y*w..(y+1)*w]);
    }
    result
}
fn color(value:&str)->Result<[u8;3],String>{
    let hex=value.strip_prefix('#').ok_or("Native outline color must be hex")?;
    if hex.len()!=6{return Err("Native outline color must have six digits".into());}
    let n=u32::from_str_radix(hex,16).map_err(|_|"Invalid native outline color")?;
    Ok([(n>>16) as u8,(n>>8) as u8,n as u8])
}
pub fn apply(frame:&mut[u8],w:u32,h:u32,amount:f64,hex:&str,parameters:&Value)->Result<(),String>{
    let (w,h)=(w as usize,h as usize);
    if w==0||h==0||frame.len()!=w*h*4{return Err("Invalid outline surface".into());}
    if !amount.is_finite()||amount<0.||amount>1024.{return Err("Invalid native outline width".into());}
    if amount==0.{return Ok(());}
    let style=parameters.get("outlineStyle").and_then(Value::as_str).unwrap_or("classic");
    if style!="classic"{return styled_alpha(frame,w,h,amount,hex,parameters);}
    let rgba=color(hex)?;
    let opacity=parameters.get("opacity").and_then(Value::as_f64).unwrap_or(100.).clamp(0.,100.)/100.;
    let softness=parameters.get("softness").and_then(Value::as_f64).unwrap_or(0.).clamp(0.,256.);
    let field=squared_distance(frame,w,h);
    for (index,px) in frame.chunks_exact_mut(4).enumerate(){
        let source_alpha=px[3] as f64/255.;if source_alpha>=1.{continue;}
        let distance=field[index].sqrt();
        let coverage=if softness>0. {((amount+softness-distance)/(2.*softness)).clamp(0.,1.)}
            else if distance<=amount {1.}else{0.};
        let halo=coverage*opacity*(1.-source_alpha);
        let total=source_alpha+halo;if total<=0.{continue;}
        for c in 0..3 {px[c]=((px[c] as f64*source_alpha+rgba[c] as f64*halo)/total).round().clamp(0.,255.) as u8;}
        px[3]=(total*255.).round().clamp(0.,255.) as u8;
    }
    Ok(())
}

fn styled_alpha(frame:&mut[u8],w:usize,h:usize,radius:f64,hex:&str,p:&Value)->Result<(),String>{
    let style=p.get("outlineStyle").and_then(Value::as_str).unwrap_or("classic");
    if !matches!(style,"neon"|"soft"|"double"|"gradient"|"electric"){return Err(format!("Unknown outline style: {style}"));}
    let secondary=color(p.get("secondaryColor").and_then(Value::as_str).unwrap_or("#8257ff"))?;let color=color(hex)?;
    let value=|key:&str,base:f64,limit:f64|p.get(key).and_then(Value::as_f64).unwrap_or(base).clamp(0.,limit);
    let (radius,softness,gap,second,opacity)=(radius.clamp(0.,120.),value("softness",8.,90.),
        value("outlineGap",3.,200.),value("secondaryWidth",4.,200.),value("opacity",96.,100.)/100.);
    let foreground:Vec<bool>=frame.chunks_exact(4).map(|px|px[3]>40).collect();
    let distance=chamfer_distance(&foreground,w,h);
    for (i,px) in frame.chunks_exact_mut(4).enumerate(){
        let distance=distance[i] as f64;
        let mut ring=0.;let mut tint=color;
        if !foreground[i]{
            let core=if distance<=radius{1.}else{0.};
            let glow=if softness>0.{(-2.*((distance-radius).max(0.)/softness).powi(2)).exp()}else{0.};
            let second_start=radius+gap;
            let stripe=if matches!(style,"double"|"neon"|"electric"|"gradient"){
                (distance-second_start+1.).min(second_start+second-distance).clamp(0.,1.)}else{0.};
            let bloom=if matches!(style,"neon"|"soft"|"electric"){
                (-((distance-radius).max(0.)/(softness*if style=="soft"{2.}else{1.5}).max(1.)).powi(2)).exp()*0.38}else{0.};
            let flicker=if style=="electric"{0.55+0.45*(i as f64*0.013+distance*1.8).sin()}else{1.};
            ring=((core*if style=="soft"{0.53}else{0.92}+glow*0.3+stripe*0.85+bloom)*opacity*flicker).clamp(0.,1.);
            if ring<=0.005{ring=0.;}else{ring=(ring*255.).round()/255.;}
            if stripe>0.35||style=="gradient"&&distance>radius*0.55{tint=secondary;}
        }
        composite_overlay(px,tint,ring,true);
    }
    Ok(())
}

fn chamfer_distance(foreground:&[bool],w:usize,h:usize)->Vec<f32>{
    let mut distance:Vec<f32>=foreground.iter().map(|&inside|if inside{0.}else{65_535.}).collect();
    let d=std::f32::consts::SQRT_2;
    for y in 0..h{for x in 0..w{let i=y*w+x;
        if x>0{distance[i]=distance[i].min(distance[i-1]+1.);}
        if y>0{distance[i]=distance[i].min(distance[i-w]+1.);}
        if x>0&&y>0{distance[i]=distance[i].min(distance[i-w-1]+d);}
        if x+1<w&&y>0{distance[i]=distance[i].min(distance[i-w+1]+d);}
    }}
    for y in (0..h).rev(){for x in (0..w).rev(){let i=y*w+x;
        if x+1<w{distance[i]=distance[i].min(distance[i+1]+1.);}
        if y+1<h{distance[i]=distance[i].min(distance[i+w]+1.);}
        if x+1<w&&y+1<h{distance[i]=distance[i].min(distance[i+w+1]+d);}
        if x>0&&y+1<h{distance[i]=distance[i].min(distance[i+w-1]+d);}
    }}
    distance
}

fn composite_overlay(px:&mut [u8],tint:[u8;3],ring:f64,redraw_source:bool){
    if (px[3]==255&&redraw_source)||(ring==0.&&!redraw_source){return;}
    let a=px[3] as f64/255.;
    let behind=a+ring*(1.-a);
    let alpha=if redraw_source{a+behind*(1.-a)}else{behind};
    if alpha>0.{for ch in 0..3{
        let under=px[ch] as f64*a*(1.-ring)+tint[ch] as f64*ring;
        let color=if redraw_source{px[ch] as f64*a+under*(1.-a)}else{under};
        px[ch]=(color/alpha).round().clamp(0.,255.) as u8;
    }}
    px[3]=(alpha*255.).round() as u8;
}

enum Matte {Alpha(Vec<bool>),Backdrop(Vec<bool>),Edges}

fn silhouette(frame:&[u8],w:usize,h:usize,mode:&str,tolerance:f64)->Matte{
    let len=w*h;
    if mode=="edge"{return Matte::Edges;}
    if mode=="alpha"||(mode=="auto"&&frame.chunks_exact(4).filter(|px|px[3]<250).count() as f64>len as f64*0.002){
        return Matte::Alpha(frame.chunks_exact(4).map(|px|px[3]>40).collect());
    }
    let corners=[0,w-1,(h-1)*w,len-1];
    let distance2=|index:usize| (0..3).map(|c|(frame[index*4+c] as f64-frame[c] as f64).powi(2)).sum::<f64>();
    let corner_limit=(tolerance*0.7+8.).powi(2);
    if corners.iter().any(|&i|distance2(i)>corner_limit){return Matte::Edges;}
    // Only the corner-connected backdrop counts. Matching colors inside
    // the subject must not become holes in its silhouette.
    let mut background=vec![false;len];
    let mut queue=Vec::<u32>::new();
    let limit=tolerance.powi(2);
    let visit=|i:usize,seen:&mut [bool],queue:&mut Vec<u32>| {
        if !seen[i]&&distance2(i)<=limit {seen[i]=true;queue.push(i as u32);}
    };
    for i in corners{visit(i,&mut background,&mut queue);}
    let mut head=0;
    while let Some(&next)=queue.get(head){
        head+=1;
        let i=next as usize;let x=i%w;
        if i>=w{visit(i-w,&mut background,&mut queue);}
        if i+w<len{visit(i+w,&mut background,&mut queue);}
        if x>0{visit(i-1,&mut background,&mut queue);}
        if x+1<w{visit(i+1,&mut background,&mut queue);}
    }
    if (queue.len() as f64)<len as f64*0.03||queue.len() as f64>len as f64*0.97{return Matte::Edges;}
    background.iter_mut().for_each(|pixel|*pixel=!*pixel);
    Matte::Backdrop(background)
}

pub fn hyper_outline(frame:&mut [u8],w:u32,h:u32,amount:f64,hex:Option<&str>,p:&Value,scale:f64){
    let (w,h)=(w as usize,h as usize);
    if w==0||h==0||amount<=0.{return;}
    let value=|key:&str,default:f64|p.get(key).and_then(Value::as_f64).unwrap_or(default);
    // The authoring compositor scales explicit pixel controls, not fallbacks.
    let pixels=|key:&str,default:f64|p.get(key).and_then(Value::as_f64).map_or(default,|v|v*scale);
    let color=hex.and_then(|hex|color(hex).ok()).unwrap_or([255;3]);
    let strength=(amount/100.).clamp(0.,1.);
    let opacity=(value("opacity",96.)/100.).clamp(0.,1.);
    let radius=(pixels("radius",8.)*strength).clamp(0.,120.);
    let softness=pixels("softness",8.).clamp(0.,90.);
    let style=p.get("outlineStyle").and_then(Value::as_str).unwrap_or("classic");
    let mode=p.get("silhouetteMode").and_then(Value::as_str).unwrap_or("auto");
    let matte=silhouette(frame,w,h,mode,value("silhouetteTolerance",30.).clamp(0.,160.));
    let redraw_source=matches!(matte,Matte::Alpha(_));
    let foreground=match matte {
        Matte::Alpha(mask)|Matte::Backdrop(mask)=>mask,
        Matte::Edges=>{
            let luma=|i:usize|frame[i*4] as f64*0.2126+frame[i*4+1] as f64*0.7152+frame[i*4+2] as f64*0.0722;
            let mut ink=vec![0;w*h];
            for y in 1..h-1{for x in 1..w-1{
                let i=y*w+x;
                let edge=(((luma(i+1)-luma(i-1)).hypot(luma(i+w)-luma(i-w))-30.)/85.).clamp(0.,1.);
                if edge>=0.08{ink[i]=(edge*opacity*strength*245.).round() as u8;}
            }}
            for (px,ink) in frame.chunks_exact_mut(4).zip(ink){composite_overlay(px,color,ink as f64/255.,false);}
            return;
        }
    };
    let distance=chamfer_distance(&foreground,w,h);
    for (i,px) in frame.chunks_exact_mut(4).enumerate(){
        let d=distance[i] as f64;
        let ring=if foreground[i]{0.}else{
            let core=if d<=radius{if style=="soft"{0.53}else{0.92}}else{0.};
            let glow=if softness>0.{(-2.*((d-radius).max(0.)/softness).powi(2)).exp()}else{0.};
            let flicker=if style=="electric"{0.55+0.45*(i as f64*0.013+d*1.8).sin()}else{1.};
            let alpha=((core+glow*0.3)*opacity*strength*flicker).clamp(0.,1.);
            if alpha<=0.005{0.}else{(alpha*255.).round()/255.}
        };
        let tint=if d<radius*0.6{color}else{[130,87,255]};
        composite_overlay(px,tint,ring,redraw_source);
    }
}
#[cfg(test)] mod tests {
    use super::*;
    fn assert_canvas_match(name:&str,actual:&[u8],expected:&[u8]){
        assert_eq!(actual.len(),expected.len());
        for (i,(a,b)) in actual.chunks_exact(4).zip(expected.chunks_exact(4)).enumerate(){
            assert!(a[3].abs_diff(b[3])<=1,"{name}: alpha differs at {i}: native {} vs canvas {}",a[3],b[3]);
            let premult=|p:&[u8],c:usize|(p[c] as f64*p[3] as f64/255.).round() as u8;
            for c in 0..3{
                assert!(premult(a,c).abs_diff(premult(b,c))<=2,"{name}: visible color differs at {i}");
            }
        }
    }

    #[test]fn styled_outlines_match_authoring_canvas_golden_pixels(){
        let source=image::load_from_memory(include_bytes!("../../../../tests/fixtures/native-outline/source.png")).unwrap().to_rgba8();
        let cases:[(&str,&[u8]);5]=[
            ("neon",include_bytes!("../../../../tests/fixtures/native-outline/neon.png")),
            ("soft",include_bytes!("../../../../tests/fixtures/native-outline/soft.png")),
            ("double",include_bytes!("../../../../tests/fixtures/native-outline/double.png")),
            ("gradient",include_bytes!("../../../../tests/fixtures/native-outline/gradient.png")),
            ("electric",include_bytes!("../../../../tests/fixtures/native-outline/electric.png")),
        ];
        for (style,bytes) in cases{
            let mut actual=source.clone().into_raw();
            let expected=image::load_from_memory(bytes).unwrap().to_rgba8();
            let p=serde_json::json!({"outlineStyle":style,"silhouetteMode":"alpha","softness":4.,
                "opacity":96.,"outlineGap":2.,"secondaryWidth":2.,"secondaryColor":"#efc9ff"});
            apply(&mut actual,64,36,3.,"#b579ff",&p).unwrap();
            assert_canvas_match(style,&actual,&expected);
        }
    }
    #[test]fn hyper_outline_matches_alpha_backdrop_and_edge_rendering(){
        let alpha=image::load_from_memory(include_bytes!("../../../../tests/fixtures/native-outline/source.png")).unwrap().into_rgba8();
        let mut opaque=[32,48,64,255].repeat(64*36);
        for y in 12..22 {for x in 21..34 {
            let pos=(y*64+x)*4;
            opaque[pos..pos+4].copy_from_slice(&[236,195,136,255]);
        }}
        let cases:[(&str,&str,&[u8],&[u8]);3]=[
            ("alpha","auto",alpha.as_raw(),include_bytes!("../../../../tests/fixtures/native-outline/hyper-alpha.png")),
            ("backdrop","auto",&opaque,include_bytes!("../../../../tests/fixtures/native-outline/hyper-backdrop.png")),
            ("edge","edge",&opaque,include_bytes!("../../../../tests/fixtures/native-outline/hyper-edge.png")),
        ];
        for (name,mode,source,golden) in cases{
            let mut actual=source.to_vec();
            let expected=image::load_from_memory(golden).unwrap().into_rgba8();
            let p=serde_json::json!({"radius":8.,"softness":5.,"opacity":96.,"silhouetteMode":mode});
            hyper_outline(&mut actual,64,36,65.,Some("#b579ff"),&p,1.);
            assert_canvas_match(name,&actual,&expected);
        }
    }
    #[test]fn outline_uses_alpha_not_full_frame(){
        let mut data=vec![0;5*5*4];data[(2*5+2)*4..(2*5+2)*4+4].copy_from_slice(&[255,0,0,255]);
        apply(&mut data,5,5,1.,"#00ff00",&Value::Null).unwrap();
        assert_eq!(&data[(2*5+2)*4..(2*5+2)*4+4],&[255,0,0,255]);
        assert_eq!(&data[(2*5+1)*4..(2*5+1)*4+4],&[0,255,0,255]);
        assert_eq!(&data[..4],&[0,0,0,0]);
    }
    #[test]fn zero_amount_is_identity(){
        let mut data=vec![0,0,0,0,1,2,3,255];let before=data.clone();
        apply(&mut data,2,1,0.,"#ffffff",&Value::Null).unwrap();assert_eq!(data,before);
    }
}
