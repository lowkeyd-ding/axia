'use client';

import {useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import Image from 'next/image';
import Icon from './Icon';
import {useAppStore} from '@/lib/store';
import {getBusinessDate} from '@/lib/businessDate';
import type {FxRates} from '@/lib/fx';
import {getPrice,quoteMeta} from '@/lib/priceApi';
import {duplicate,lookupName,marketCurrency,maxText,normalizeSymbol,validateImport,type Draft,type ImportRow} from '@/lib/positionImport';

type Row=Draft & {selected:boolean};
type Props={account?:string;rates:FxRates;close:()=>void;done:(count:number,name:string)=>void};

async function screenshot(file:File) {
  if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size>12*1024*1024)
    throw Error('请选择 12 MB 以内的 PNG、JPG 或 WebP 截图。');
  const bitmap=await createImageBitmap(file);
  try {
    const canvas=document.createElement('canvas');
    const scale=Math.min(1,3000/Math.max(bitmap.width,bitmap.height));
    canvas.width=Math.round(bitmap.width*scale);
    canvas.height=Math.round(bitmap.height*scale);
    const ctx=canvas.getContext('2d');
    if (!ctx) throw Error();
    ctx.fillStyle='#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const url=canvas.toDataURL('image/jpeg',0.94);
    if (url.length>4000000) throw Error('图片过大，请裁剪至持仓列表后重试。');
    return url;
  } finally {bitmap.close();}
}

const control='block w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-sm text-zinc-900 outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100';
export default function PositionImport({account,rates,close,done}:Props) {
  const accounts=useAppStore(s=>s.accounts);
  const positions=useAppStore(s=>s.positions);
  const [accountId,setAccount]=useState(account || (accounts.length===1?accounts[0].id:''));
  const target=accounts.find(a=>a.id===accountId);
  const [text,setText]=useState('');
  const [image,setImage]=useState('');
  const [rows,setRows]=useState<Row[]>([]);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState('');
  const modal=useRef<HTMLDialogElement>(null);
  const content=useRef<HTMLDivElement>(null);
  const request=useRef<AbortController|null>(null);
  const review=rows.length>0;
  const selected=rows.filter(row=>row.selected);
  const issues=rows.map(row=>validateImport(row,accountId,positions,selected));
  const invalid=rows.some((row,i)=>row.selected && issues[i]);
  const ready=!!target && !busy && (review ? selected.length>0 && !invalid : !!(text.trim() || image) && text.length<=maxText);

  useEffect(()=>{
    const dialog=modal.current!;
    dialog.showModal();
    return ()=>{request.current?.abort();dialog.close();};
  },[]);
  useEffect(()=>{content.current?.scrollTo(0,0);},[review]);
  async function load(file?:File) {
    if (!file || busy || review) return;
    setBusy('正在读取文件');setError('');
    try {
      if (/\.(csv|tsv|txt)$/i.test(file.name)) {
        if (file.size>100000) throw Error('文件过大，请分批复制表格。');
        const bytes=await file.arrayBuffer();
        let raw=new TextDecoder().decode(bytes);
        if (raw.includes('\ufffd')) raw=new TextDecoder('gb18030').decode(bytes);
        if (raw.includes('\u0000')) throw Error('无法读取此文件，请直接粘贴表格。');
        setText(raw);
      } else {setImage('');setImage(await screenshot(file));}
    } catch(e) {setError(e instanceof Error && e.name==='Error' && e.message || '文件读取失败，请换一张清晰的截图。');}
    finally {setBusy('');}
  }
  async function identify() {
    if (!ready || review || request.current) return;
    const controller=new AbortController();
    request.current=controller;
    setBusy('正在识别持仓');setError('');
    try {
      const res=await fetch('/api/assistant',{method:'POST',signal:controller.signal,cache:'no-store',
        headers:{'Content-Type':'application/json','X-Axia-Assistant':'1','X-Axia-Import':'positions'},
        body:JSON.stringify({action:'positions',text,image})});
      const result=await res.json();
      if (!res.ok || !result.rows?.length) {
        setError(result.error || '未识别到持仓，请检查资料。');return;
      }
      const current=useAppStore.getState().positions;
      setRows(result.rows.map((r:ImportRow)=>({...r,selected:!duplicate(r,current,accountId)})));
    } catch {setError('识别中断，请检查网络或减小文件后重试。');}
    finally {request.current=null;setBusy('');}
  }
  function edit(index:number,change:Partial<Row>) {
    setError('');
    setRows(old=>old.map((row,i)=>i===index ? {...row,...change}:row));
  }
  function normalize(index:number,row:Row) {
    const symbol=normalizeSymbol(row.symbol,row.currency);
    const currency=marketCurrency(symbol,row.assetType);
    edit(index,{symbol,currency:row.currency || currency,name:row.name || lookupName(symbol,row.assetType)});
  }
  async function fillPrices() {
    setBusy('正在查询行情');setError('');
    const missing=rows.filter(r=>r.selected && !r.currentPrice && marketCurrency(r.symbol,r.assetType)===r.currency &&
      (r.assetType==='stock'||r.assetType==='fund') && r.currency);
    let missed=0;
    try {
      for (let i=0;i<missing.length;i+=4) {
        if (!modal.current?.open) return;
        await Promise.all(missing.slice(i,i+4).map(async row=>{
          const quote=await getPrice(row.symbol,row.assetType==='stock'?'stock':'fund');
          if (!quote) {missed++;return;}
          edit(rows.indexOf(row),{currentPrice:String(quote.price),quote:quoteMeta(quote),name:row.name || quote.name || ''});
        }));
      }
      if (missed || !missing.length) setError('有现价未能获取，请核对代码、币种或手动填写。');
    } finally {setBusy('');}
  }
  function commit() {
    if (!ready || !review || !target) return;
    const result=useAppStore.getState().importPositions(accountId,selected,rates);
    if (!result.success) {setError(result.error || '导入失败，请核对数据。');return;}
    done(selected.length,target.name);
  }
  const source=<>
    {image && <div className="overflow-auto rounded-xl border border-zinc-200 bg-zinc-50">
      <Image unoptimized src={image} alt="待核对的持仓截图" width={1200} height={800} className="mx-auto h-auto max-h-72 w-auto object-contain"/>
    </div>}
    {review && text && <pre className="max-h-44 overflow-auto rounded-lg bg-zinc-50 p-3 text-xs">{text}</pre>}
  </>;
  return <dialog ref={modal} aria-labelledby="import-title" onCancel={e=>{e.preventDefault();close();}}
    onPaste={e=>{const file=e.clipboardData.files[0];if (file && !review) {e.preventDefault();void load(file);}}}
    className="m-auto max-h-[94dvh] w-[min(94vw,830px)] max-w-none rounded-2xl bg-white text-zinc-900 shadow-xl backdrop:bg-slate-900/35">
    <div className="flex max-h-[94dvh] flex-col">
      <header className="flex items-center justify-between border-b border-zinc-100 px-5 py-4">
        <h2 id="import-title" className="flex items-center gap-2 text-lg font-semibold text-blue-900"><Icon name="spark" size={21}/>AI 导入持仓</h2>
        <button aria-label="关闭导入" className="px-2 text-xl text-zinc-500" onClick={close}>×</button>
      </header>
      {!accounts.length ? <div className="space-y-5 p-6">
        <p>请先创建一个账户，用来保存识别后的持仓。</p>
        <Link className="primary" href="/accounts?new=1">添加账户</Link>
      </div> : <>
      <div ref={content} className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-6">
        <label className="block text-sm font-medium">导入账户
          <select className={control+' mt-1.5'} value={accountId} disabled={!!busy} onChange={e=>{
            const id=e.target.value;setAccount(id);setError('');
            setRows(old=>old.map(row=>({...row,selected:row.selected && !duplicate(row,positions,id)})));
          }}>
            <option value="">请选择一个账户</option>
            {accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.currency||'CNY'}</option>)}
          </select>
        </label>
        {!review ? <>
          <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-blue-300 bg-blue-50/60 px-4 py-6 text-center text-sm text-blue-800 hover:bg-blue-50 focus-within:ring-2">
            <Icon name="snapshot" size={25}/><b>选择持仓截图或表格文件</b>
            <span className="text-xs text-zinc-500">也可直接粘贴截图 · JPG、PNG、WebP、CSV、TSV、TXT</span>
            <input className="sr-only" type="file" accept="image/png,image/jpeg,image/webp,.csv,.tsv,.txt" disabled={!!busy}
              onChange={e=>{void load(e.target.files?.[0]);e.target.value='';}}/>
          </label>
          {source}
          {image && <button className="text-sm text-blue-700" disabled={!!busy} onClick={()=>setImage('')}>移除截图</button>}
          <label className="block text-sm font-medium">粘贴持仓文字或 Excel 表格
            <textarea className={control+' mt-1.5 resize-y leading-6'} rows={4} value={text} disabled={!!busy} onChange={e=>setText(e.target.value)}
              placeholder={'例如：美团 03690，持有 200 股，成本 85 港元，现价 78 港元\n或从 Excel 复制包含列名和持仓数据的区域。'}/>
          </label>
          {text.length>maxText && <p className="text-sm text-amber-800">文字超过 12,000 字符，请分批识别。</p>}
          <p className="rounded-xl bg-zinc-50 p-3 text-xs leading-5 text-zinc-600">仅支持股票和基金，每次最多 30 行。点击“开始识别”会把上方截图和文字发送至 DeepSeek，请先遮挡姓名、账号等隐私信息。不会附带本机账本，也不会写入对话历史。</p>
        </> : <>
          <details className="space-y-2 text-sm text-blue-700"><summary className="cursor-pointer">查看原始资料</summary>{source}</details>
          <div className="rounded-xl bg-blue-50 p-3 text-sm leading-6 text-blue-900">
            识别到 {rows.length} 行，已选 {selected.length} 行。请逐项核对股数、每股成本、现价和币种，尤其留意港股通的人民币成本。买入日期留空按今天入账。
            <p>仅新增期初持仓，不扣现金，不生成交易。账户已有持仓默认不选。</p>
          </div>
          {selected.some(row=>!row.currentPrice) && <button disabled={!!busy} className="secondary" onClick={fillPrices}>查询并补齐缺失现价</button>}
          {rows.map((row,i)=>{
            const known=lookupName(row.symbol,row.assetType);
            return <fieldset key={i} disabled={!!busy} className={'min-w-0 rounded-xl border p-3 sm:p-4 '+(row.selected?'border-blue-200':'border-zinc-200 bg-zinc-50')}>
              <label className="mb-3 flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={row.selected} onChange={e=>edit(i,{selected:e.target.checked})}/>
                第 {i+1} 行 {row.selected?'':'· 不导入'} {duplicate(row,positions,accountId) && '· 账户已有'}
              </label>
              <div className="grid grid-cols-2 gap-3 text-xs leading-6 text-zinc-600 sm:grid-cols-4">
                <label>类型<select className={control} value={row.assetType} onChange={e=>edit(i,{assetType:e.target.value,quote:undefined})}>
                  <option value="">请选择</option><option value="stock">股票</option><option value="fund">基金</option></select></label>
                <label>代码<input className={control} value={row.symbol} onBlur={()=>normalize(i,row)} onChange={e=>edit(i,{symbol:e.target.value.toUpperCase(),quote:undefined})}/></label>
                <label>名称<input className={control} value={row.name} onChange={e=>edit(i,{name:e.target.value})}/></label>
                <label>币种<select className={control} value={row.currency} onChange={e=>edit(i,{currency:e.target.value,quote:undefined})}>
                  {!['CNY','HKD','USD'].includes(row.currency) && <option value={row.currency}>{row.currency||'请选择'}</option>}
                  <option value="CNY">人民币</option><option value="HKD">港元</option><option value="USD">美元</option></select></label>
                {(['quantity','avgCost','currentPrice'] as const).map((key,j)=><label key={key}>{['持仓数量','单位成本','现价 / 净值'][j]}
                  <input inputMode="decimal" placeholder="待补充" className={control} value={row[key]}
                    onChange={e=>edit(i,{[key]:e.target.value.trim(),...(key==='currentPrice'?{quote:undefined}:{})})}/></label>)}
                <label>买入日期<input type="date" max={getBusinessDate()} className={control} value={row.buyDate} onChange={e=>edit(i,{buyDate:e.target.value})}/></label>
              </div>
              {known && known!==row.name && <p className="mt-2 text-xs text-amber-800">代码对应的本地名称为 {known}，请核对。</p>}
              {row.quote && <p className="mt-2 text-xs text-zinc-500">现价来自 {row.quote.source} · {row.quote.timestamp}</p>}
              {row.selected && issues[i] && <p className="mt-2 text-sm text-amber-800">{issues[i]}</p>}
            </fieldset>;
          })}
        </>}
      </div>
      <footer className="border-t border-zinc-100 px-4 py-4 sm:px-6">
        {error && <p role="alert" className="mb-2 text-sm text-amber-800">{error}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {review ? <button className="text-sm text-blue-700" disabled={!!busy} onClick={()=>{setRows([]);setError('');}}>返回修改资料</button> :
            <span className="text-xs text-zinc-500">识别后可编辑，确认才入账</span>}
          <button className="primary disabled:opacity-45" disabled={!ready} onClick={review?commit:identify}>
            {busy || (review?'确认导入 '+selected.length+' 条':'开始识别')}
          </button>
        </div>
      </footer>
      </>}
    </div>
  </dialog>;
}
