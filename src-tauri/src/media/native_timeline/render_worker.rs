//! Bounded pipeline: source decode/CPU effects, GPU composition/readback, and
//! encoding run on independent workers. The old render thread waited for a GPU
//! readback before it could even prepare the next layer. Keep frame order and
//! final encoder acknowledgements; no frame dropping or reduced resolution.
use super::retained_gpu::{Renderer,Layer};
use crate::media::stream::{ExportPacket,NativeFrameStages};
use std::{sync::{mpsc,Arc,atomic::{AtomicBool,Ordering}},time::Instant};

pub(super) enum Pixels {Gpu(Vec<Layer>,[u8;3]),Ready(Vec<u8>)}
struct Task {index:u32,pixels:Pixels,ack:mpsc::Sender<Result<NativeFrameStages,String>>,timing:mpsc::Sender<f64>}
pub(super) struct Worker {sender:Option<mpsc::SyncSender<Task>>,worker:Option<std::thread::JoinHandle<()>>}
impl Worker{
    pub fn new(mut renderer:Option<Renderer>,encoder:mpsc::SyncSender<ExportPacket>,cancelled:Arc<AtomicBool>,frames:u32)->Result<Self,String>{
        // One batch can wait while the previous three GPU frames are read
        // back and encoded. All queues stay bounded and preserve frame order.
        let (tx,rx)=mpsc::sync_channel::<Task>(3);
        let worker=std::thread::Builder::new().name("huelith-gpu-compose".into()).spawn(move||{
            'pipeline: while let Ok(first)=rx.recv(){
                let count=3.min(frames.saturating_sub(first.index));
                let mut tasks=vec![first];
                for _ in 1..count{match rx.recv(){Ok(task)=>tasks.push(task),Err(_)=>break 'pipeline,}}
                let mut submitted=Vec::new();
                for task in tasks{
                    if cancelled.load(Ordering::Relaxed){let _=task.ack.send(Err("Native export cancelled".into()));break 'pipeline;}
                    let start=Instant::now();
                    let result=match task.pixels{
                        Pixels::Ready(pixels)=>Ok((Some(pixels),None)),
                        Pixels::Gpu(layers,background)=>renderer.as_mut().ok_or("GPU compositor unavailable".to_string())
                            .and_then(|renderer|renderer.submit(&layers,background)).map(|ticket|(None,Some(ticket))),
                    };
                    match result{
                        Ok((pixels,ticket))=>submitted.push((task.index,task.ack,task.timing,pixels,ticket,start)),
                        Err(error)=>{let _=task.ack.send(Err(format!("GPU frame {} failed: {error}",task.index+1)));break 'pipeline;},
                    }
                }
                for (index,ack,timing,pixels,ticket,start) in submitted{
                    let result=if let Some(ticket)=ticket{renderer.as_mut().unwrap().readback(ticket)}else{Ok(pixels.unwrap())};
                    let _=timing.send(start.elapsed().as_secs_f64()*1000.);
                    match result{
                        Ok(rgba)=>{if encoder.send(ExportPacket::Frame{index,rgba,ack}).is_err(){break 'pipeline;}},
                        Err(error)=>{let _=ack.send(Err(format!("GPU frame {} failed: {error}",index+1)));break 'pipeline;},
                    }
                }
            }
        }).map_err(|e|e.to_string())?;
        Ok(Self{sender:Some(tx),worker:Some(worker)})
    }
    pub fn submit(&self,index:u32,pixels:Pixels,ack:mpsc::Sender<Result<NativeFrameStages,String>>)->Result<mpsc::Receiver<f64>,String>{
        let (timing,rx)=mpsc::channel();
        self.sender.as_ref().ok_or("Render pipeline closed")?.send(Task{index,pixels,ack,timing})
            .map_err(|_|"Render pipeline stopped accepting frames".to_string())?;
        Ok(rx)
    }
}
impl Drop for Worker{
    fn drop(&mut self){self.sender.take();if let Some(worker)=self.worker.take(){let _=worker.join();}}
}
