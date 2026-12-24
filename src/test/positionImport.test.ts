import {afterEach,beforeEach,expect,it} from 'vitest';
import {useAppStore,clearSyncTimer} from '@/lib/store';
import {parseImportAnswer,validateImport,type Draft} from '@/lib/positionImport';
import {emptyRates} from '@/lib/fx';
import {getBusinessDate} from '@/lib/businessDate';

const stock:Draft={assetType:'stock',symbol:'00700',name:'腾讯控股',currency:'HKD',
  quantity:'200',avgCost:'310.1',currentPrice:'321',buyDate:''};
const fund:Draft={assetType:'fund',symbol:'000001',name:'测试基金',currency:'CNY',
  quantity:'33.1289',avgCost:'1.1001',currentPrice:'1.2356',buyDate:'2024-03-18'};
const rates={...emptyRates(),HKD:.85};
const {getState,setState}=useAppStore;
const save=(rows:Draft[],accountId='a')=>getState().importPositions(accountId,rows,rates);
beforeEach(()=>{
  setState({positions:[],lots:[],trades:[],accounts:['a','b'].map(id=>({
    id,name:'隔离账户',type:'securities',currency:'CNY',balance:1288,createdAt:'2023-01-01',updatedAt:'2023-01-01',
  }))});
});
afterEach(clearSyncTimer);

it('maps public names and market suffixes without inventing missing cost or quote',()=>{
  const rows=parseImportAnswer(JSON.stringify({rows:[
    {assetType:'stock',symbol:'700.HK',quantity:'1,200.45'},
    {assetType:'stock',name:'美团'},
    {assetType:'stock',symbol:'SH600519'},
    {assetType:'stock',symbol:'aapl.us'},
  ]}));
  expect(rows[0]).toMatchObject({symbol:'00700',currency:'HKD',quantity:'1200.45',avgCost:'',currentPrice:''});
  expect(rows[1].symbol).toBe('03690');
  expect(rows[2]).toMatchObject({symbol:'600519',currency:'CNY'});
  expect(rows[3]).toMatchObject({symbol:'AAPL',currency:'USD'});
  expect(()=>parseImportAnswer('{"rows":[],"overflow":true}')).toThrow();
  expect(()=>parseImportAnswer(JSON.stringify({rows:Array(31).fill(stock)}))).toThrow();
});
it.each([{quantity:'0'},{quantity:'1e9'},{quantity:'1.00001'},{avgCost:''},{avgCost:'-2'},
  {currentPrice:'0'},{currentPrice:'一百'},{symbol:'700'},{currency:'CNY'},{buyDate:'2025-02-29'},{buyDate:'2999-01-01'}])
('rejects invalid rows and saves none of the batch %o',patch=>{
  expect(save([fund,{...stock,...patch}]).success).toBe(false);
  expect(getState().positions).toHaveLength(0);
  expect(getState().lots).toHaveLength(0);
});
it('creates linked opening lots in one update and leaves balances and trades unchanged',()=>{
  const updates:string[]=[];
  const unsubscribe=useAppStore.subscribe(s=>updates.push(s.positions.length+'/'+s.lots.length));
  expect(save([stock,fund]).success).toBe(true);
  unsubscribe();
  expect(updates).toEqual(['2/2']);
  const {positions,lots,trades,accounts}=getState();
  expect(trades).toHaveLength(0);
  expect(accounts[0].balance).toBe(1288);
  expect(positions[0]).toMatchObject({buyDate:getBusinessDate(),quantity:200,openingFx:.85,quote:{tier:'manual'}});
  expect(lots[0]).toMatchObject({positionId:positions[0].id,opening:true,fxToCny:.85,price:310.1,remainingQuantity:200});
  expect(lots[1]).toMatchObject({positionId:positions[1].id,price:1.1001,quantity:33.1289});
  expect(lots[1].fxToCny).toBeUndefined();
});
it('rechecks duplicates and account existence at commit time',()=>{
  expect(save([stock,stock]).success).toBe(false);
  expect(save([stock],'missing').success).toBe(false);
  expect(save([stock]).success).toBe(true);
  expect(save([fund,stock]).success).toBe(false);
  expect(getState().lots).toHaveLength(1);
  expect(save([stock],'b').success).toBe(true);
  expect(validateImport(stock,'a',[{...getState().positions[0],symbol:'700.HK'}],[stock])).toContain('已有');
});
