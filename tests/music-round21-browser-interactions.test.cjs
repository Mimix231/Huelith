const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
function transpile(file) {return ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;}
const helper={exports:{}};
new Function('module','exports',transpile('src/editor/music/instrument-browser.ts'))(helper,helper.exports);
function buildBrowser(){
  let slots=[],pointer=0;
  const react={
    useState(initial){const current=pointer++;if(!(current in slots))slots[current]=typeof initial==='function'?initial():initial;
      return [slots[current],next=>{slots[current]=typeof next==='function'?next(slots[current]):next;}];},
    useEffect(){},
    useMemo(fn){return fn();},
    useRef(initial){const current=pointer++;if(!(current in slots))slots[current]={current:initial};return slots[current];},
  };
  const jsx={jsx:(type,props)=>({type,props:props??{}}),jsxs:(type,props)=>({type,props:props??{}}),Fragment:Symbol('Fragment')};
  const icons=new Proxy({}, {get:(_,name)=>name});
  const required={react,'react/jsx-runtime':jsx,'@mui/icons-material':icons,
    '../../editor/music/instrument-browser':helper.exports,'./InstrumentBrowser.css':{}};
  const module={exports:{}};
  new Function('module','exports','require',transpile('src/components/music/InstrumentBrowser.tsx'))(module,module.exports,name=>{
    if(name in required)return required[name];throw Error(`Unexpected ${name}`);
  });
  return {render(props){pointer=0;return module.exports.default(props);}};
}
function walk(node,predicate,out=[]){if(!node)return out;
  if(Array.isArray(node)){for(const element of node)walk(element,predicate,out);return out;}
  if(typeof node!=='object')return out;
  if(predicate(node))out.push(node);
  walk(node.props?.children,predicate,out);return out;
}
const bank={id:'real-sf2',name:'UNDERTALE.sf2',source:'cache://soundfont/real-sf2',imported:true,subtitle:'',presetCount:2,presets:[
  {bank:0,preset:0,name:'Grand Piano'},{bank:0,preset:80,name:'Retro Lead'},
]};
const initial={libraries:[bank],loadedIds:['real-sf2'],track:{id:'track',name:'Track 1',soundfont:'real-sf2',bank:0,preset:0},
  importing:false,onClose(){},onImport(){},onRelink(){},onChoose(){},onAudition(){}};

test('Instrument workshop really searches, chooses, auditions and favorites existing presets',()=>{
  const browser=buildBrowser();const chosen=[],auditioned=[];
  const props={...initial,onChoose:(_,preset)=>chosen.push(preset.name),onAudition:(_,preset)=>auditioned.push(preset.name)};
  let tree=browser.render(props);
  const search=walk(tree,node=>node.type==='input'&&node.props['aria-label']==='Search imported instruments')[0];
  assert.ok(search);
  search.props.onChange({target:{value:'retro'}});
  tree=browser.render(props);
  const select=walk(tree,node=>node.type==='button'&&node.props.title==='Select Retro Lead')[0];
  const audition=walk(tree,node=>node.type==='button'&&node.props['aria-label']==='Audition Retro Lead')[0];
  assert.ok(select);assert.ok(audition);
  select.props.onClick();audition.props.onClick();
  assert.deepEqual(chosen,['Retro Lead']);assert.deepEqual(auditioned,['Retro Lead']);
  const favorite=walk(tree,node=>node.type==='button'&&node.props['aria-label']==='Favorite Retro Lead')[0];
  favorite.props.onClick();tree=browser.render(props);
  assert.equal(walk(tree,node=>node.type==='button'&&node.props['aria-label']==='Unfavorite Retro Lead').length,1);
  const favoritesOnly=walk(tree,node=>node.type==='button'&&node.props['aria-pressed']===false&&node.props.children?.some?.(child=>child==='Favorites'))[0];
  assert.ok(favoritesOnly);
  favoritesOnly.props.onClick();tree=browser.render(props);
  assert.equal(walk(tree,node=>node.type==='button'&&node.props.title==='Select Retro Lead').length,1);
});

test('Instrument workshop only renders one page of huge imported bank initially',()=>{
  const browser=buildBrowser();const many={...bank,presetCount:600,presets:Array.from({length:600},(_,i)=>({bank:Math.floor(i/128),preset:i%128,name:`Preset ${i}`}))};
  let tree=browser.render({...initial,libraries:[many]});
  assert.equal(walk(tree,node=>node.type==='button'&&typeof node.props.title==='string'&&node.props.title.startsWith('Select Preset')).length,72);
  const more=walk(tree,node=>node.type==='button'&&String(node.props.children).includes('Show more'))[0];
  assert.ok(more);
  more.props.onClick();tree=browser.render({...initial,libraries:[many]});
  assert.equal(walk(tree,node=>node.type==='button'&&typeof node.props.title==='string'&&node.props.title.startsWith('Select Preset')).length,144);
});
