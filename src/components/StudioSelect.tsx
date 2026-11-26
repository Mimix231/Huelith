import {MenuItem,Select,type SelectChangeEvent} from '@mui/material';

type Option<T extends string>={value:T;label:string;disabled?:boolean};
type Props<T extends string>={label:string;value:T;options:readonly Option<T>[];onChange:(value:T)=>void;
  disabled?:boolean;className?:string};

/** Shared desktop select surface with the same keyboard navigation and focus
 * return as the other Huelith menus. */
export default function StudioSelect<T extends string>({label,value,options,onChange,disabled,className}:Props<T>){
  function choose(event:SelectChangeEvent<T>){
    const selected=options.find(option=>option.value===event.target.value&&!option.disabled);
    if(selected)onChange(selected.value);
  }
  return <Select<T> size="small" variant="outlined" fullWidth displayEmpty value={value} disabled={disabled}
    inputProps={{'aria-label':label}} className={`huelith-studio-select${className?' '+className:''}`}
    onChange={choose} MenuProps={{slotProps:{paper:{className:'huelith-popup huelith-listbox'}}}}>
    {options.map(option=><MenuItem key={option.value} value={option.value} disabled={option.disabled}>{option.label}</MenuItem>)}
  </Select>;
}
