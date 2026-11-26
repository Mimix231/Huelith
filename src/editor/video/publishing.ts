import {durationOf, type VideoRange, type VideoScene, type VideoTimeline} from './timeline';

export const PUBLISH_FIELDS = {
  titles: 'Title options', description: 'Description', tags: 'Tags', hashtags: 'Hashtags',
  chapters: 'Chapters', comment: 'Pinned comment', thumbnail: 'Thumbnail text',
  shortsTitle: 'Shorts title', shortsDescription: 'Shorts description', keywords: 'Search keywords',
  tiktokCaption: 'TikTok caption', reelsCaption: 'Reels caption',
} as const;
export type PublishField = keyof typeof PUBLISH_FIELDS;
export const PUBLISH_PLATFORMS={
  youtube:{label:'YouTube',fields:['titles','description','tags','hashtags','chapters','comment','thumbnail','keywords']},
  shorts:{label:'Shorts',fields:['shortsTitle','shortsDescription','hashtags','comment','keywords']},
  tiktok:{label:'TikTok',fields:['tiktokCaption','hashtags','keywords']},
  reels:{label:'Reels',fields:['reelsCaption','hashtags','keywords']},
} as const satisfies Record<string,{label:string;fields:readonly PublishField[]}>;
export type PublishPlatform=keyof typeof PUBLISH_PLATFORMS;
export type PublishingBrief = {language: 'en' | 'nl'; topic: string; audience: string; notes: string; keywords: string};
export type PublishingDraft = {brief: PublishingBrief; fields: Partial<Record<PublishField, string>>; range?:Pick<VideoRange,'start'|'end'>;
  platform?:PublishPlatform};
export const PUBLISH_FIELDS_LIST = Object.keys(PUBLISH_FIELDS) as PublishField[];

const wordsToIgnore = new Set(('and the for with from this that have when will your their what are was has had our you ' +
  'but now just then video clip still here about really would there they them can lets more into why how ' +
  'het een van met dat die voor wat waar bij jij wij zijn maar ook mijn als nog hier dan gaat veel deze wordt moet door aan').split(' '));
const tokens = (value: string) => (value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
  .filter(term => term.length > 2 && /\p{L}/u.test(term) && !wordsToIgnore.has(term));
const line = (value: string) => value.replace(/\s+/g, ' ').trim();
const shorten = (value: string, limit: number) => value.length <= limit ? value :
  value.slice(0, limit - 1).replace(/\s+\S*$/, '').trimEnd() + '…';
const uniqueLines = (value: string, separator: RegExp) => [...new Map(value.split(separator).map(item => line(item))
  .filter(Boolean).map(item => [item.toLowerCase(), item])).values()];
const termKey=(value:string)=>value.normalize('NFKC').toLowerCase();

export function validPublishingDraft(value: unknown): value is PublishingDraft {
  if (!value || typeof value !== 'object') return false;
  const {brief,fields,range,platform}=value as Partial<PublishingDraft>;
  return !!brief&&['en','nl'].includes(brief.language)&&[brief.topic,brief.audience,brief.notes,brief.keywords]
    .every(item=>typeof item==='string'&&item.length<=5000)
    && (platform===undefined||typeof platform==='string'&&Object.hasOwn(PUBLISH_PLATFORMS,platform))
    && (range === undefined || !!range && Number.isFinite(range.start) && Number.isFinite(range.end) && range.start >= 0 && range.end > range.start)
    && !!fields && typeof fields === 'object' && !Array.isArray(fields)
    && Object.entries(fields).every(([key, item]) => Object.hasOwn(PUBLISH_FIELDS,key) && typeof item === 'string' && item.length <= 12000);
}

export function publishingEvidence(timeline: VideoTimeline, range?: Pick<VideoRange, 'start' | 'end'>) {
  const start = range?.start ?? 0;
  const duration = durationOf(timeline);
  const end = Math.min(range?.end ?? duration, duration);
  type Entry={time:number;text:string};
  const cues:Entry[]=[],overlays:Entry[]=[];
  function visit(scene:VideoScene,origin:number,lo:number,hi:number,depth:number){
    if(depth>6)return;
    const visible=new Set(scene.tracks.filter(track=>!track.muted&&track.kind!=='audio').map(track=>track.id));
    for(const clip of scene.clips){
      const entered=origin+clip.start,exited=entered+clip.duration;
      if(!visible.has(clip.trackId)||entered>=hi||exited<=lo||
        clip.opacity<=0&&!clip.keyframes?.some(key=>key.parameter==='opacity'&&key.value>0))continue;
      if(clip.compound){
        visit(clip.compound,entered-clip.sourceIn,Math.max(lo,entered),Math.min(hi,exited),depth+1);
        continue;
      }
      if(clip.assetId||clip.shape||clip.adjustment||!clip.title?.trim())continue;
      const text=line(clip.caption?.words?.length&&(entered<lo||exited>hi)
        ?clip.caption.words.filter(word=>entered+word.end>lo&&entered+word.start<hi).map(word=>word.text).join(' ')
        :clip.title).slice(0,240);
      if(text)(clip.caption?cues:overlays).push({time:Math.max(lo,entered)-start,text});
    }
  }
  visit(timeline,0,start,end,0);
  cues.sort((a,b)=>a.time-b.time);overlays.sort((a,b)=>a.time-b.time);
  const markers = (timeline.markers ?? []).filter(marker => marker.kind === 'marker' && marker.label?.trim()
    && marker.time >= start && marker.time < end)
    .map(marker => ({time: marker.time - start, text: line(marker.label ?? '')})).sort((a,b) => a.time - b.time);
  const frequency = new Map<string,number>();
  const keywords=new Map<string,{text:string;score:number;source:'Title overlay'|'Caption'|'Marker';example:Entry}>();
  for(const [entries,source,weight] of [[overlays,'Title overlay',5],[markers,'Marker',3],[cues,'Caption',1]] as const){
    for(const entry of entries){
      const terms=entry.text.match(/[\p{L}\p{N}]+/gu)??[];
      const candidates=new Set<string>();
      for(let i=0;i<terms.length;i++){
        if(!tokens(terms[i]).length)continue;
        frequency.set(termKey(terms[i]),(frequency.get(termKey(terms[i]))??0)+weight);
        for(let length=1;length<=3&&i+length<=terms.length;length++){
          if(!tokens(terms[i+length-1]).length)break;
          const phrase=terms.slice(i,i+length).join(' ');
          if(phrase.length<=55)candidates.add(phrase);
        }
      }
      for(const text of candidates){
        const key=termKey(text),prev=keywords.get(key);
        const score=weight*(text.includes(' ')?2:1);
        if(prev)prev.score+=score;
        else keywords.set(key,{text,score,source,example:entry});
      }
    }
  }
  const terms = [...frequency.keys()].sort((a,b) => frequency.get(b)! - frequency.get(a)! || a.localeCompare(b));
  const phrases=[...keywords.values()].sort((a,b)=>b.score-a.score||a.example.time-b.example.time||a.text.localeCompare(b.text));
  return {cues, markers, overlays, terms, phrases:phrases.slice(0,60),duration: Math.max(0, end - start)};
}
type Evidence = ReturnType<typeof publishingEvidence>;

export function publishingStamp(seconds: number) {
  const whole = Math.floor(seconds);
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(whole / 3600);
  return (hours ? `${hours}:` : '') + `${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}`;
}

export function suggestPublishing(name: string, brief: PublishingBrief, evidence: Evidence): Record<PublishField, string> {
  const nl = brief.language === 'nl';
  const topic = line(brief.topic) || evidence.overlays.find(item=>tokens(item.text).length>=2)?.text || line(name) || (nl ? 'Mijn video' : 'My video');
  const lead = shorten(topic, 80);
  const requested = uniqueLines(brief.keywords, /[,;\n]/);
  const known = new Set([...tokens(topic), ...tokens(brief.notes), ...evidence.terms]);
  const grounded = requested.filter(item => tokens(item).length > 0 && tokens(item).every(term => known.has(term)));
  const ranked=uniqueLines([...grounded,...evidence.phrases.map(item=>item.text),lead].join('\n'),/\n/);
  const tags: string[]=[];
  for(const term of ranked){
    if(term.length<=60&&[...tags,term].join(', ').length<=440)tags.push(term);
    if(tags.length===12)break;
  }
  const moments = evidence.markers.length ? evidence.markers : evidence.cues;
  const highlights = uniqueLines([...evidence.overlays.slice(0,12),...moments.slice(0,24)].map(item => item.text).join('\n'), /\n/).slice(0,3);
  const focus = highlights.find(item => item.toLowerCase() !== lead.toLowerCase());
  const audience = line(brief.audience);
  const titles = uniqueLines([lead, focus ? `${lead} | ${shorten(focus, 52)}` : '',
    audience ? (nl ? `${lead} voor ${audience}` : `${lead} for ${audience}`) : '',
    `${lead} | ${nl ? 'Hoogtepunten' : 'Highlights'}`].filter(Boolean).map(item => shorten(item,100)).join('\n'), /\n/);
  const opener = brief.notes.trim() || (audience ? (nl ? `${lead} voor ${audience}.` : `${lead} for ${audience}.`) : lead);
  const chapters = [{time: 0, text: moments.find(item => item.time < 1)?.text || (nl ? 'Begin' : 'Start')}];
  for (const item of moments) {
    const time = Math.floor(item.time);
    if (time - chapters.at(-1)!.time >= 10 && evidence.duration - time >= 10 && chapters.length < 16) chapters.push({...item,time});
  }
  return {
    titles: titles.join('\n'),
    description: shorten([opener, highlights.length ? `${nl?'In deze video':'In this video'}\n${highlights.map(item => `• ${shorten(item,140)}`).join('\n')}` : ''].filter(Boolean).join('\n\n'), 5000),
    tags: tags.join(', '),
    hashtags: uniqueLines(tags.slice(0,4).map(item => '#'+item.replace(/[^\p{L}\p{N}_]/gu,'').slice(0,40)).filter(item => item.length > 1).join(' '), /\s+/).join(' '),
    chapters: chapters.length >= 3 ? chapters.map(item => `${publishingStamp(item.time)} ${shorten(item.text,72)}`).join('\n') : '',
    comment: nl ? 'Welk moment vond je het leukst? Deel je tijdstip hieronder.' : 'Which moment stood out to you? Share the timestamp below.',
    thumbnail: uniqueLines([lead.split(' ').slice(0,4).join(' '), focus?.split(' ').slice(0,4).join(' ') ?? ''].join('\n'), /\n/).join('\n'),
    shortsTitle: shorten(focus ? `${focus} | ${lead}` : lead,100),
    shortsDescription: shorten([focus, lead, '#Shorts'].filter(Boolean).join('\n'),500),
    keywords:ranked.slice(0,20).join('\n'),
    tiktokCaption:shorten([focus??lead,audience?(nl?`Voor ${audience}.`:`For ${audience}.`):'',
      nl?'Welk moment viel jou op?':'Which moment stood out?'].filter(Boolean).join('\n'),300),
    reelsCaption:shorten([lead,focus,nl?'Bewaar dit voor later.':'Save this for later.'].filter(Boolean).join('\n'),500),
  };
}

export function publishingChecks(draft: PublishingDraft, name: string, evidence: Evidence) {
  const f = draft.fields;
  const checks: {label: string; detail: string; blocking?: boolean}[] = [];
  const platform=draft.platform??'youtube';
  const titles = (platform==='shorts'?f.shortsTitle:f.titles)?.split(/\r?\n/).map(line).filter(Boolean) ?? [];
  const subject = new Set(tokens(`${name} ${draft.brief.topic} ${draft.brief.notes}`));
  const transcript = new Set(evidence.terms);
  const supported = new Set([...subject, ...transcript]);
  const grounded = (value: string) => tokens(value).some(term => supported.has(term));
  if (!titles.length&&(platform==='youtube'||platform==='shorts')) checks.push({label:'Title',detail:'Write or generate a title option.'});
  if (titles.some(title => title.length > 100 || /[<>]/.test(title)) || (f.shortsTitle?.length ?? 0) > 100)
    checks.push({label:'Title length',detail:'Keep each title at 100 characters or fewer and remove angle brackets.',blocking:true});
  if (titles.some(title => !grounded(title))) checks.push({label:'Title relevance',detail:'Review titles that share no terms with the project, brief, or captions.'});
  const body=platform==='tiktok'?f.tiktokCaption:platform==='reels'?f.reelsCaption:platform==='shorts'?f.shortsDescription:f.description;
  const firstLine = line(body?.split(/\r?\n/).find(item => line(item)) ?? '');
  if (firstLine.length < 12 || !grounded(firstLine)) checks.push({label:'Description opening',detail:'Use the first line to identify the subject of the edit.'});
  if ((f.description?.length ?? 0) > 5000 || (f.shortsDescription?.length ?? 0) > 5000)
    checks.push({label:'Description length',detail:'Keep video descriptions at 5,000 characters or fewer.',blocking:true});
  const tags = (f.tags ?? '').split(/[,;\n]/).map(line).filter(Boolean);
  const hashtags = (f.hashtags ?? '').split(/\s+/).filter(Boolean);
  if((f.tags?.length??0)>500)checks.push({label:'Tag length',detail:'Keep the YouTube tag list at 500 characters or fewer.',blocking:true});
  if (tags.length > uniqueLines(f.tags ?? '', /[,;\n]/).length || hashtags.length > uniqueLines(f.hashtags ?? '', /\s+/).length
    || titles.length > uniqueLines(f.titles ?? '', /\n/).length || tags.length > 15 || hashtags.length > 10)
    checks.push({label:'Repetition',detail:'Remove duplicates and keep the keyword list focused (up to 15 tags and 10 hashtags here).',blocking:true});
  if (hashtags.some(tag => !/^#[\p{L}\p{N}_]+$/u.test(tag))) checks.push({label:'Hashtags',detail:'Use # followed by letters, digits, or underscores.',blocking:true});
  const unknown = [...tags, ...uniqueLines(draft.brief.keywords, /[,;\n]/)].filter(item => !grounded(item));
  if (unknown.length) checks.push({label:'Keyword relevance',detail:`Confirm these terms against the edit or add context to the brief. ${[...new Set(unknown)].slice(0,8).join(', ')}`});
  if (evidence.cues.length && titles.some(title => !tokens(title).some(term => transcript.has(term))))
    checks.push({label:'Transcript review',detail:'At least one title has no terms in the captions. Check that it describes what appears on screen.'});
  if ((f.chapters ?? '').trim()) {
    const times = f.chapters!.trim().split(/\r?\n/).map(entry => {
      const match = /^(?:(\d+):)?(\d{1,2}):([0-5]\d)\s+\S/.exec(entry.trim());
      return match && (!match[1] || Number(match[2]) < 60) ? Number(match[1] ?? 0)*3600 + Number(match[2])*60 + Number(match[3]) : NaN;
    });
    if (times.length < 3 || times[0] !== 0 || times.some((time,index) => !Number.isFinite(time) || (index > 0 && time-times[index-1] < 10))
      || evidence.duration-times.at(-1)! < 10) {
      checks.push({label:'Chapter timing',detail:'Start at 00:00 and use at least three ascending timestamps with ten seconds or more per chapter.',blocking:true});
    }
  }
  if (!evidence.cues.length) checks.push({label:'Captions',detail:'This range has no visible captions to use as evidence.'});
  if (!f.thumbnail?.trim() || f.thumbnail.split(/\r?\n/).some(item=>line(item).split(' ').length > 6))
    checks.push({label:'Thumbnail readability',detail:'Try a short line of text and check its contrast at small sizes.'});
  return checks;
}

export function publishingPlatformText(draft:PublishingDraft){
  const fields:readonly PublishField[]=PUBLISH_PLATFORMS[draft.platform??'youtube'].fields;
  return fields.flatMap(key=>{
    const text=draft.fields[key]?.trim();
    return text?[`${PUBLISH_FIELDS[key]}\n${text}`]:[];
  }).join('\n\n');
}

export function publishingPackage(name: string, draft: PublishingDraft, format: 'txt'|'json') {
  if (format === 'json') return JSON.stringify({format:'huelith-publishing', version:1, name, ...draft}, null, 2) + '\n';
  return [name, draft.brief.language === 'nl' ? 'Nederlands' : 'English', ...PUBLISH_FIELDS_LIST.flatMap(key => {
    const field = draft.fields[key]?.trim();
    return field ? [`${PUBLISH_FIELDS[key]}\n${field}`] : [];
  })].join('\n\n') + '\n';
}
