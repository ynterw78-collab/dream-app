// A warm Node instance shares a read-only voice. No user audio or messages are stored.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const headers = { 'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff' };
const fail = (code, status) => Response.json({ok:false,code}, {status,headers});
let ready, busy = false;
let budget = 24, last = Date.now();
function allowed() {
  const now = Date.now();
  budget = Math.min(24, budget + (now - last) / 2000);
  last = now;
  if(budget < 1) return false;
  budget--;
  return true;
}

async function loadVoice() {
  const {default:sherpa} = await import('sherpa-onnx-node');
  const {archive, lengths, digest} = await import('../../voice/model.mjs');
  const data = gunzipSync(Buffer.from(archive, 'base64'), {maxOutputLength: 22*1024*1024});
  if(createHash('sha256').update(data).digest('hex') !== digest) throw Error('voice data invalid');
  const folder = await mkdtemp(join(tmpdir(), 'dream-vits-'));
  try {
    const vits = {noiseScale:.54, noiseScaleW:.58};
    let offset = 0;
    for(const [i,name] of ['model','tokens','lexicon'].entries()){
      vits[name] = join(folder, name + (i === 0 ? '.onnx' : '.txt'));
      await writeFile(vits[name], data.subarray(offset,offset+lengths[i]), {mode:0o600});
      offset += lengths[i];
    }
    return await sherpa.OfflineTts.createAsync({
      model:{vits, numThreads:2, provider:'cpu',debug:0}
    });
  } finally { await rm(folder,{recursive:true,force:true}); }
}

function spokenText(text) {
  return text.replace(/https?:\/\/\S+/g,'链接').replace(/\bAI\b/gi,'人工智能')
    .replace(/(\d{1,2}):(\d{2})/g,'$1点$2分')
    .replace(/\d/g, d=>'零一二三四五六七八九'[+d])
    .replace(/[“”「」‘’《》"'*#~～]/g,'')
    .replace(/[\n;；:：、…]+/g,'，')
    .replace(/[,，\s]+/g,'，').replace(/，*([？?。.！!])，*/g,'$1')
    .replace(/^[，。！？]+|，+$/g,'').replace(/^嗯[，。]/,'嗯，').trim();
}

// Leave a short breath between sentences. Fade the edges to avoid a click on earbuds.
function encodeWav(clips, rate){
  const n=clips.reduce((sum,c)=>sum+c.samples.length+c.pause,0);
  const buf=Buffer.alloc(44+n*2);
  buf.write('RIFF');buf.writeUInt32LE(36+n*2,4);buf.write('WAVEfmt ',8);
  buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);
  buf.writeUInt32LE(rate,24);buf.writeUInt32LE(rate*2,28);
  buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(n*2,40);
  let pos=44;
  for(const {samples, pause} of clips){
    for(let i=0;i<samples.length;i++,pos+=2){
      const edge=Math.min(1,i/112,(samples.length-1-i)/172);
      buf.writeInt16LE(Math.round(Math.max(-1,Math.min(1,samples[i]))*edge*30500),pos);
    }
    pos+=2*pause;
  }
  return buf;
}

async function moon(text,signal) {
  const clean=spokenText(text);
  if(!/[\u4e00-\u9fff]/.test(clean)||clean.length>160)return fail('INVALID_TEXT',400);
  if(busy||!allowed())return fail('BUSY',429);
  busy=true;
  let stage='MODEL_LOAD';
  try {
    if(!ready)ready=loadVoice().catch(e=>{ready=null;throw e});
    const voice=await ready;
    const sentences=clean.match(/[^。！？.!?]+[。！？.!?]*/g)||[];
    if(sentences.length>6)return fail('TOO_MANY_PHRASES',400);
    const clips=[];
    stage='SYNTHESIS';
    for(const sentence of sentences) {
      if(signal?.aborted)return fail('CANCELLED',408);
      if(!/[\u4e00-\u9fff]/.test(sentence))continue;
      const question=/[?？]/.test(sentence);
      const speed=question?.98:sentence.length<10?.91:.955;
      const {samples,sampleRate}=await voice.generateAsync({text:sentence,sid:0,speed});
      if(!samples?.length||sampleRate!==22050)return fail('NO_AUDIO',502);
      clips.push({samples,pause:Math.floor(sampleRate*(question?.18:.23))});
    }
    if(!clips.length)return fail('NO_AUDIO',502);
    clips.at(-1).pause=0;
    return new Response(encodeWav(clips,22050),{headers:{...headers,'Content-Type':'audio/wav','X-Dream-Voice':'moon-v1'}});
  } catch(error) {
    const code=['ERR_MODULE_NOT_FOUND','MODULE_NOT_FOUND','ERR_DLOPEN_FAILED','ENOENT','EROFS','EACCES'].includes(error?.code)?error.code:stage;
    return fail(code,503);
  } finally {busy=false}
}

export async function onRequest({request,env}) {
  if(request.method!=='POST')return fail('METHOD_NOT_ALLOWED',405);
  if(request.headers.get('sec-fetch-site')==='cross-site')return fail('FORBIDDEN',403);
  if(!/^application\/json\b/i.test(request.headers.get('content-type')||''))return fail('JSON_REQUIRED',415);
  if(Number(request.headers.get('content-length'))>4096)return fail('BODY_TOO_LARGE',413);
  let body;
  try{body=await request.json()}catch{return fail('BAD_REQUEST',400)}
  const text=typeof body?.text==='string'?body.text.trim():'';
  if(!text||text.length>800)return fail('INVALID_TEXT',400);
  const e={...process.env,...env};
  const url=e.TTS_API_URL?.trim(), key=e.TTS_API_KEY?.trim();
  if(!url||!key) {
    if(body.voice!=='moon'||e.TTS_DISABLED==='1')return fail('NOT_CONFIGURED',503);
    return moon(text,request.signal);
  }
  if(!allowed())return fail('BUSY',429);
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),10000);
  try {
    const res=await fetch(url,{
      method:'POST',redirect:'error',signal:controller.signal,
      headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
      body:JSON.stringify({model:e.TTS_MODEL||'tts-1',voice:e.TTS_VOICE||'alloy',input:text,response_format:'mp3'})
    });
    const type=res.headers.get('content-type')||'';
    if(!res.ok||!/^audio\//i.test(type))return fail('UPSTREAM_ERROR',502);
    const audio=await res.arrayBuffer();
    if(!audio.byteLength)return fail('NO_AUDIO',502);
    return new Response(audio,{headers:{...headers,'Content-Type':type,'X-Dream-Voice':'remote'}});
  }catch{return fail('UPSTREAM_ERROR',502)}
  finally{clearTimeout(timer)}
}
