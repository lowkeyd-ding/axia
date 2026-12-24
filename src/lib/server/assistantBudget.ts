import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { query } from './db';
import { getBusinessMonth } from '../domain/businessDate';

export const limits = {
  'deepseek-flash': { input:2, output:8, max:1400 },
  'deepseek-v4-pro': { input:9, output:27, max:4096 },
} as const;
export type Model = keyof typeof limits;

// Conservative estimate in micro-yuan at peak rates. Do not assume discounts or cache hits.
export function charge(model:Model,input:number,output:number) {
  const price = limits[model];
  return price.input*input+price.output*output;
}
function file(month:string) {
  return join(process.cwd(),'.axia-private','usage-'+month+'.json');
}
function read(month:string) {
  const name = file(month);
  if (!existsSync(name)) return 0;
  const value = JSON.parse(readFileSync(name,'utf8')).micro;
  if (!Number.isSafeInteger(value) || value<0) throw Error('usage');
  return value as number;
}
function write(month:string,micro:number) {
  const name = file(month);
  mkdirSync(join(process.cwd(),'.axia-private'),{mode:0o700,recursive:true});
  writeFileSync(name+'.tmp',JSON.stringify({micro}),{mode:0o600});
  renameSync(name+'.tmp',name);
}
function monthlyLimit() {
  const limit = Number(process.env.AXIA_AI_MONTHLY_CNY ?? 10);
  if (!Number.isFinite(limit) || limit<0) throw Error('limit');
  return limit;
}
export function budget() {
  const month = getBusinessMonth();
  return {month,limit:monthlyLimit(),used:read(month)/1e6};
}

// The local app runs in one Node process. Reserve synchronously before awaiting the provider.
// A lost response may have been billed, so leave its reservation in place.
export function reserve(model:Model,bytes:number) {
  const {month,limit} = budget();
  const held = charge(model,bytes+512,limits[model].max);
  const previous = read(month);
  if (previous+held>Math.floor(limit*1e6)) return;
  write(month,previous+held);
  return (actual:number) => {
    if (!Number.isSafeInteger(actual) || actual<0) return;
    write(month,Math.max(0,read(month)-held)+actual);
  };
}

// A shared site can have several workers. Keep one atomic counter per month in PostgreSQL.
// No questions, account data, credentials or answers are written to this table.
export async function reserveShared(model:Model, bytes:number) {
  const held = charge(model, bytes+512, limits[model].max);
  const cap = Math.floor(monthlyLimit()*1e6);
  if (held>cap) return;
  const month = getBusinessMonth();
  const result = await query(
    `INSERT INTO axia_ai_usage (month_key,micro) VALUES ($1,$2)
      ON CONFLICT (month_key) DO UPDATE SET micro=axia_ai_usage.micro+EXCLUDED.micro
      WHERE axia_ai_usage.micro+EXCLUDED.micro <= $3 RETURNING micro`,
    [month,held,cap],
  );
  if (result.rowCount!==1) return;
  return async (actual:number)=>{
    if (!Number.isSafeInteger(actual) || actual<0) return;
    await query('UPDATE axia_ai_usage SET micro=micro+$2 WHERE month_key=$1',[month,actual-held]);
  };
}
