const fs=require('fs'), assert=require('assert');
const src=fs.readFileSync(require('path').join(__dirname, '..', 'customer-app', 'app.js'),'utf8');
const grab=(name)=>{ const i=src.indexOf('function '+name+'('); const j=src.indexOf('\n  }',i); return src.slice(i,j+4); };
const code = grab('stageIndex')+'\n'+grab('isReturned')+'\n'+grab('headlineFor');
const STAGES=[{label:'استلمنا الطلب'},{label:'تحت الشغل'},{label:'جاهز للاستلام'},{label:'تم التسليم'}];
const f = new Function('STAGES', code + '\nreturn {stageIndex:stageIndex, headlineFor:headlineFor};')(STAGES);
const cases=[
 ['في انتظار الاستلام',2],['جاهز للاستلام',2],['تحت الشغل',1],['قيد التنفيذ',1],
 ['تم التسليم',3],['مرتجع',0],['جديدة',0],['',0]
];
for(const [st,exp] of cases) assert.strictEqual(f.stageIndex({status:st}), exp, 'stage for "'+st+'"');
assert.strictEqual(f.headlineFor({status:'في انتظار الاستلام'}),'جاهز للاستلام','headline must follow the stage');
assert.strictEqual(f.headlineFor({status:'تحت الشغل'}),'تحت الشغل');
assert.strictEqual(f.headlineFor({status:'تم التسليم'}),'تم التسليم');
assert.strictEqual(f.headlineFor({status:'مرتجع'}),'مرتجع');
console.log('stages ok: في انتظار الاستلام -> جاهز للاستلام, headline always equals the stage');
