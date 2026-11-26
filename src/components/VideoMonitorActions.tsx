import {useState} from 'react';
import {AspectRatio,Check,ExpandMore,Fullscreen,ImageOutlined,MonitorOutlined,PhotoCameraOutlined,VolumeOff,VolumeUp} from '@mui/icons-material';
import {Button,Dialog,DialogActions,DialogContent,DialogTitle,Divider,ListItemText,Menu,MenuItem,TextField} from '@mui/material';
import {CANVAS_FORMATS,validDeliverySize,type CanvasSize} from '../editor/video/canvas-formats';
import './VideoVelocity.css';

type Props={
  aspect:string;size:CanvasSize;original?:CanvasSize;settingsOpen:boolean;onSettings:()=>void;
  onFormat?:(format:CanvasSize|'original')=>void;onShort?:()=>void;shortFromRange?:boolean;
  saving:boolean;canSave:boolean;onSaveFrame:()=>void;onEditFrame?:()=>void;
  muted:boolean;onMute:()=>void;onFullscreen:()=>void;
};

/** Small, accessible monitor actions. Huelith's existing VideoStudioHints
 * positions tooltips BELOW the buttons using data-hint. */
export default function VideoMonitorActions(props:Props){
  const [anchor,setAnchor]=useState<HTMLElement|null>(null),[custom,setCustom]=useState(false);
  const [width,setWidth]=useState(''),[height,setHeight]=useState('');
  const chosen=(size:CanvasSize)=>props.size.width===size.width&&props.size.height===size.height;
  const size={width:Number(width),height:Number(height)};
  const select=(format:CanvasSize|'original')=>{setAnchor(null);setCustom(false);props.onFormat?.(format);};
  return <div className="hv-player-display hv-velocity-monitor-actions" role="toolbar" aria-label="Preview tools">
    {props.onFormat&&<button type="button" className="hv-velocity-icon-button hv-aspect-button"
      aria-label={`Canvas aspect ratio · ${props.aspect}`} aria-haspopup="menu" aria-expanded={!!anchor}
      data-hint="Canvas aspect ratio" onClick={event=>setAnchor(event.currentTarget)}>
      <AspectRatio/><span className="hv-velocity-aspect">{props.aspect}</span><ExpandMore className="hv-velocity-chevron"/>
    </button>}
    <Menu anchorEl={anchor} open={!!anchor} onClose={()=>setAnchor(null)} slotProps={{list:{'aria-label':'Canvas formats'}}}>
      <MenuItem onClick={()=>select('original')} selected={chosen(props.original??props.size)}>Original</MenuItem>
      <MenuItem onClick={()=>{setAnchor(null);setWidth(String(props.size.width));setHeight(String(props.size.height));setCustom(true);}}>Custom…</MenuItem>
      <Divider/>
      {CANVAS_FORMATS.map(format=><MenuItem key={format.label} selected={chosen(format)} onClick={()=>select(format)}>
        <ListItemText primary={format.label} secondary={format.hint}/>{chosen(format)?<Check fontSize="small"/>:
          <span aria-hidden="true" style={{width:format.width>=format.height?18:10,height:format.width>=format.height?10:17,
            marginLeft:14,border:'1px solid currentColor',opacity:.65}}/>}
      </MenuItem>)}
      <Divider/>
      <MenuItem disabled={!props.onShort} onClick={()=>{setAnchor(null);props.onShort?.();}}>
        {props.shortFromRange?'Create 9:16 short from range':'Create 9:16 short copy'}
      </MenuItem>
    </Menu>
    {custom&&<Dialog open onClose={()=>setCustom(false)} aria-labelledby="hv-custom-canvas">
      <DialogTitle id="hv-custom-canvas">Custom canvas</DialogTitle>
      <DialogContent>
        <p>Enter even pixel dimensions for MP4 delivery.</p>
        <div className="hv-pair">
          <TextField autoFocus size="small" type="number" label="Width" value={width} onChange={event=>setWidth(event.target.value)}/>
          <TextField size="small" type="number" label="Height" value={height} onChange={event=>setHeight(event.target.value)}/>
        </div>
      </DialogContent>
      <DialogActions><Button onClick={()=>setCustom(false)}>Cancel</Button>
        <Button disabled={!validDeliverySize(size)} onClick={()=>select(size)}>Apply</Button></DialogActions>
    </Dialog>}
    <button type="button" className="hv-velocity-icon-button"
      aria-label="Monitor settings" data-hint="Monitor settings"
      aria-expanded={props.settingsOpen} aria-pressed={props.settingsOpen} onClick={props.onSettings}>
      <MonitorOutlined/>
    </button>
    {props.onEditFrame&&<button type="button" className="hv-velocity-icon-button hv-edit-frame"
      aria-label="Edit frame as image" data-hint="Edit frame as image" disabled={props.saving||!props.canSave} onClick={props.onEditFrame}>
      <ImageOutlined/>
    </button>}
    <button type="button" className="hv-velocity-icon-button hv-save-frame"
      aria-label="Save playhead frame as PNG" data-hint="Save frame as PNG · current playhead"
      disabled={props.saving||!props.canSave} aria-busy={props.saving} onClick={props.onSaveFrame}>
      <PhotoCameraOutlined/><span className="hv-velocity-sr-only">{props.saving?'Saving PNG frame':'Save frame PNG'}</span>
    </button>
    <button type="button" className="hv-velocity-icon-button"
      aria-label={props.muted?'Unmute preview':'Mute preview'} data-hint={props.muted?'Unmute preview':'Mute preview'}
      aria-pressed={props.muted} onClick={props.onMute}>
      {props.muted?<VolumeOff/>:<VolumeUp/>}
    </button>
    <button type="button" className="hv-velocity-icon-button"
      aria-label="Toggle fullscreen preview" data-hint="Fullscreen preview" onClick={props.onFullscreen}>
      <Fullscreen/>
    </button>
  </div>;
}
