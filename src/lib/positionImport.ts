import type {Position} from '@/types';
import symbols from '@/data/symbols.json';
import {getBusinessDate} from './businessDate';

export const maxRows=30;
export const maxText=12000;
export type ImportRow={
  symbol:string; name:string; assetType:string; currency:string;
  quantity:string; avgCost:string; currentPrice:string; buyDate:string;
};
export type Draft=ImportRow & {quote?:Position['quote']};
export type Opening=Pick<Position,'symbol'|'name'|'quantity'|'avgCost'|'currentPrice'|'buyDate'|'currency'|'assetType'|'accountId'|'openingFx'|'quote'>;

export function normalizeSymbol(raw:string,currency:string) {
  const s=raw.normalize('NFKC').trim().toUpperCase();
  if (/^(?:HK\d{1,5}|\d{1,5}\.HK)$/.test(s) || (currency==='HKD' && /^\d{1,5}$/.test(s)))
    return s.replace(/^HK|\.HK$/g,'').padStart(5,'0');
  if (/^(SH|SZ|BJ)\d{6}$/.test(s)) return s.slice(2);
  if (/^\d{6}\.(SH|SZ|BJ)$/.test(s)) return s.slice(0,6);
  return s.replace(/\.US$/,'');
}

export function marketCurrency(symbol:string,type:string) {
  if (/^\d{6}$/.test(symbol)) return 'CNY';
  if (type==='stock' && /^\d{5}$/.test(symbol)) return 'HKD';
  if (type==='stock' && /^[A-Z]{1,5}$/.test(symbol)) return 'USD';
  return '';
}
export function lookupName(symbol:string,type:string) {
  const rows=type==='fund' ? symbols.funds : type==='stock' ? symbols.stocks : [];
  return rows.find(s=>s.symbol===symbol)?.name ?? '';
}
function field(raw:unknown,limit=40) {
  if (typeof raw!=='string' && typeof raw!=='number') return '';
  const value=String(raw).normalize('NFKC').trim();
  return value.length>limit || /[\u0000-\u001f]|sk-[\w-]{12,}/i.test(value) ? '' : value;
}
function amount(value:unknown) {
  const s=field(value);
  return /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replaceAll(',','') : s;
}

// Construct an allowlist instead of passing any model-provided account, ids or quotes through.
export function parseImportAnswer(answer:string):ImportRow[] {
  const result=JSON.parse(answer);
  if (!Array.isArray(result?.rows) || result.rows.length>maxRows || result.overflow===true) throw Error('invalid batch');
  return result.rows.map((raw:Record<string,unknown>)=>{
    if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw Error('invalid row');
    const currency=field(raw.currency).toUpperCase();
    let symbol=normalizeSymbol(field(raw.symbol),currency);
    const assetType=raw.assetType==='stock'||raw.assetType==='fund'?raw.assetType:'';
    const name=field(raw.name,60);
    if (!symbol && name && assetType) {
      const catalog=assetType==='stock'?symbols.stocks:symbols.funds;
      const exact=catalog.filter(s=>s.name===name || s.name.replace(/-(SW|W|S|B)$/,'')===name);
      if (exact.length===1) symbol=exact[0].symbol;
    }
    return {assetType,symbol,name:name||lookupName(symbol,assetType),
      currency:currency||marketCurrency(symbol,assetType),quantity:amount(raw.quantity),
      avgCost:amount(raw.avgCost),currentPrice:amount(raw.currentPrice),buyDate:field(raw.buyDate)};
  });
}

function decimal(s:string) {
  if (!/^\d{1,12}(\.\d{1,4}0*)?$/.test(s)) return NaN;
  const n=Number(s);
  return n<=Number.MAX_SAFE_INTEGER/10000 ? n : NaN;
}
export function duplicate(row:ImportRow,existing:Position[],accountId:string) {
  return !!row.symbol && existing.some(p=>p.accountId===accountId &&
    normalizeSymbol(p.symbol,p.currency||'HKD')===row.symbol && p.assetType===row.assetType);
}

export function validateImport(row:Draft,accountId:string,existing:Position[],selected:Draft[],today=getBusinessDate()) {
  const {assetType,symbol,currency,name,buyDate}=row;
  const unit=marketCurrency(symbol,assetType);
  if (assetType!=='stock' && assetType!=='fund') return '请选择股票或基金';
  if (!unit) return '请核对代码，港股填 5 位，内地证券填 6 位，美股填字母';
  if (currency!==unit && !(assetType==='fund' && currency==='USD')) return '币种与代码不符，请核对市场和价格单位';
  if (!name.trim() || name.length>60 || /[\u0000-\u001f]/.test(name)) return '请填写证券名称';
  if (duplicate(row,existing,accountId)) return '该账户已有此持仓，请取消勾选或更换账户';
  if (selected.filter(r=>r.symbol===symbol && r.assetType===assetType).length>1) return '本批次有重复代码，请只保留一行';
  if (!(decimal(row.quantity)>0)) return '请填写正数持仓数量，最多 4 位小数';
  if (!(decimal(row.avgCost)>=0)) return '请填写每股或每份成本，最多 4 位小数';
  if (!(decimal(row.currentPrice)>0)) return '请补充现价或净值，最多 4 位小数';
  if (Math.max(Number(row.currentPrice),Number(row.avgCost))*Number(row.quantity)>Number.MAX_SAFE_INTEGER/100)
    return '金额过大，请核对单位';
  if (buyDate && (!/^\d{4}-\d{2}-\d{2}$/.test(buyDate) || buyDate<'1900-01-01' || buyDate>today ||
    !Number.isFinite(Date.parse(buyDate)) || new Date(buyDate).toISOString().slice(0,10)!==buyDate))
    return '请核对买入日期，不能晚于今天';
  return '';
}
