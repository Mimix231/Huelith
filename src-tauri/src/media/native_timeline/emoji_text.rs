//! Round 12: retain native video export throughput while supporting real
//! coloured emoji glyphs and joined Unicode grapheme clusters in titles.
//! Normal titles still use the original fast fontdue path. This path uses
//! cosmic-text's system font fallback, shaping and swash colour glyph cache.
use std::{collections::{HashMap,HashSet,VecDeque},sync::{Arc,Mutex,OnceLock}};
use cosmic_text::{Attrs,Buffer,Color,Family,FontSystem,Metrics,Shaping,Style,SwashCache,Weight,Align};

const CACHE_LIMIT: usize = 24 * 1024 * 1024;
const MAX_SIDE: usize = 7680;

pub(super) fn has_emoji(text:&str)->bool{
    text.chars().any(|c|matches!(c as u32,
        0x1F000..=0x1FAFF|0x2600..=0x27BF|0x2300..=0x23FF|
        0x00A9|0x00AE|0x203C|0x2049|0x2122|0x2139|0x20E3))
}

struct Bitmap {width:usize,height:usize,rgba:Vec<u8>,ink:Option<[usize;4]>}
struct State {
    fonts:FontSystem, glyphs:SwashCache,
    layers:HashMap<String,Arc<Bitmap>>, order:VecDeque<String>, bytes:usize,
    checked_faces:HashSet<String>,
}
impl State {
    fn new()->Self{Self{fonts:FontSystem::new(),glyphs:SwashCache::new(),
        layers:HashMap::new(),order:VecDeque::new(),bytes:0,checked_faces:HashSet::new()}}
    fn remember(&mut self,key:String,bitmap:Arc<Bitmap>){
        self.bytes+=bitmap.rgba.len();
        self.order.push_back(key.clone());self.layers.insert(key,bitmap);
        while self.bytes>CACHE_LIMIT {
            let Some(old)=self.order.pop_front() else{break};
            if let Some(frame)=self.layers.remove(&old){self.bytes-=frame.rgba.len();}
        }
    }
}
static CACHE:OnceLock<Mutex<State>>=OnceLock::new();

pub(super) struct TextOptions<'a> {
    pub family:&'a str,pub size:f32,pub weight:u16,pub italic:bool,
    pub color:[u8;3],pub line_height:f32,pub letter_spacing:f32,
    pub max_width:usize,pub align:&'a str,
    pub background:Option<[u8;3]>,
}

/// Draw shaped colour emoji/text at the authored title location. An LRU holds
/// the *small title image* (not a whole 1080p RGBA buffer) across frames.
/// Swash uses the installed system emoji font's colour glyph data where present.
pub(super) fn draw(frame:&mut [u8],frame_width:u32,frame_height:u32,
    text:&str,options:&TextOptions<'_>)->Result<(),String>{
    let width=options.max_width.clamp(1,frame_width as usize).min(MAX_SIDE);
    let size=options.size.max(1.0);
    // Allow enough space for multiline wrapping, without allocating a whole
    // 1080p image for the common one-line title. The shaped result below sets
    // the final bitmap height from the actual layout run count.
    let max_height=frame_height as usize;
    let key=format!("{}|{}|{}|{}|{}|{:?}|{}|{}|{}|{}",
        text,options.family,options.size,options.weight,options.italic,
        options.color,options.line_height,options.letter_spacing,width,options.align);
    let cache=CACHE.get_or_init(||Mutex::new(State::new()));
    let mut cache=cache.lock().map_err(|_|"Colour emoji font cache unavailable")?;
    let image=if let Some(existing)=cache.layers.get(&key){Arc::clone(existing)}else{
        let face_key=format!("{}:{}:{}",options.family.to_lowercase(),options.weight,options.italic);
        if !cache.checked_faces.contains(&face_key) {
            // The requested editor face must really be installed. Fallback is
            // allowed for missing emoji glyphs, NOT for a missing chosen font.
            let _=crate::font_catalog::font_bytes(options.family,options.weight,options.italic)?;
            cache.checked_faces.insert(face_key);
        }
        let mut buffer=Buffer::new(&mut cache.fonts,Metrics::new(size,options.line_height.max(1.0)));
        buffer.set_size(Some(width as f32),None);
        buffer.set_wrap(cosmic_text::Wrap::Word);
        let font=options.family;
        let attrs=Attrs::new().family(Family::Name(font)).weight(Weight(options.weight))
            .style(if options.italic{Style::Italic}else{Style::Normal})
            .letter_spacing(options.letter_spacing/size);
        let alignment=match options.align{"left"=>Align::Left,"right"=>Align::Right,_=>Align::Center};
        buffer.set_text(text,&attrs,Shaping::Advanced,Some(alignment));
        buffer.shape_until_scroll(&mut cache.fonts,false);
        let height=(buffer.layout_runs().count().max(1) as f32*options.line_height.max(size)
            +size*0.3).ceil() as usize;
        let height=height.clamp(1,max_height).min(MAX_SIDE);
        buffer.set_size(Some(width as f32),Some(height as f32));
        let mut rgba=vec![0_u8;width*height*4];
        let color=Color::rgb(options.color[0],options.color[1],options.color[2]);
        let State{fonts,glyphs,..}=&mut *cache;
        buffer.draw(fonts,glyphs,color,|x,y,w,h,color|{
            let [red,green,blue,alpha]=color.as_rgba();
            if alpha==0{return;}
            for cy in y.max(0)..(y+h as i32).min(height as i32){
                for cx in x.max(0)..(x+w as i32).min(width as i32){
                    let at=(cy as usize*width+cx as usize)*4;
                    let back=rgba[at+3] as u32;
                    let source=alpha as u32;
                    let total=source+((back*(255-source)+127)/255);
                    if total==0{continue;}
                    for (i,channel) in [red,green,blue].iter().enumerate(){
                        let previous=rgba[at+i] as u32;
                        let blended=*channel as u32*source+((previous*back*(255-source)+127)/255);
                        rgba[at+i]=((blended+total/2)/total).min(255) as u8;
                    }
                    rgba[at+3]=total.min(255) as u8;
                }
            }
        });
        let mut ink=None::<[usize;4]>;
        for (index,pixel) in rgba.chunks_exact(4).enumerate(){
            if pixel[3]==0{continue;}
            let x=index%width;let y=index/width;
            if let Some(bounds)=&mut ink {
                bounds[0]=bounds[0].min(x);bounds[1]=bounds[1].min(y);
                bounds[2]=bounds[2].max(x);bounds[3]=bounds[3].max(y);
            }else{ink=Some([x,y,x,y]);}
        }
        let image=Arc::new(Bitmap{width,height,rgba,ink});
        // Large one-off text layers are rendered but not cached.
        if image.rgba.len()<=CACHE_LIMIT {cache.remember(key,image.clone());}
        image
    };
    drop(cache);
    let dest_x=(frame_width as i64-image.width as i64)/2;
    let dest_y=(frame_height as i64-image.height as i64)/2;
    let stride=frame_width as usize;
    if let (Some(background),Some(ink))=(options.background,image.ink){
        let padding=(size as f64*0.23).max(4.0) as i64;
        let left=(dest_x+ink[0] as i64-padding).clamp(0,frame_width as i64);
        let right=(dest_x+ink[2] as i64+padding).clamp(0,frame_width as i64);
        let top=(dest_y+ink[1] as i64-padding).clamp(0,frame_height as i64);
        let bottom=(dest_y+ink[3] as i64+padding).clamp(0,frame_height as i64);
        for y in top..bottom {for x in left..right {
            let at=(y as usize*stride+x as usize)*4;
            frame[at..at+3].copy_from_slice(&background);
            frame[at+3]=255;
        }}
    }
    for y in 0..image.height{
        let target_y=dest_y+y as i64;
        if !(0..frame_height as i64).contains(&target_y){continue;}
        for x in 0..image.width{
            let target_x=dest_x+x as i64;
            if !(0..frame_width as i64).contains(&target_x){continue;}
            let src=(y*image.width+x)*4;
            let a=image.rgba[src+3] as u32;
            if a==0{continue;}
            let dst=(target_y as usize*stride+target_x as usize)*4;
            let back=frame[dst+3] as u32;
            let total=a+((back*(255-a)+127)/255);
            for channel in 0..3 {
                let mix=image.rgba[src+channel] as u32*a+
                    ((frame[dst+channel] as u32*back*(255-a)+127)/255);
                frame[dst+channel]=((mix+total/2)/total.max(1)).min(255) as u8;
            }
            frame[dst+3]=total.min(255) as u8;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn detect_combined_emoji(){
        assert!(has_emoji("Minecraft 💜🎮 👩🏽‍🚀 🏳️‍🌈 🇳🇱 1️⃣"));
        assert!(!has_emoji("Minecraft title and subtitles"));
    }
}
