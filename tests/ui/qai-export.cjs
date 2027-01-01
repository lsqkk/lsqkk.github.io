// Reproduce the actual Python path + basename call with a real Pyodide worker.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();
    await page.goto('http://127.0.0.1:4321/a/qai/',{waitUntil:'domcontentloaded'});
    const result=await page.evaluate(async()=>{
      const {executeInBrowserSandbox}=await import('/assets/js/qai-sandbox.mjs');
      return executeInBrowserSandbox({language:'python',artifacts:'explicit',code:[
        'path="/work/storage_monthly_cost_R2_B2_S3.csv"',
        'with open(path,"w",encoding="utf-8-sig") as f: f.write("name,cost\\nR2,36.82")',
        'output_file(path,"storage_monthly_cost_R2_B2_S3.csv")',
        'output_file(path)'
      ].join('\n')});
    });
    assert.ok(result.ok,JSON.stringify(result.error));
    assert.deepEqual(result.data.raw_artifacts.map(a=>[a.filename,a.content]),[['storage_monthly_cost_R2_B2_S3.csv','name,cost\nR2,36.82']]);
    console.log('PASS Python /work path, basename, explicit export once');
  }finally{await browser.close()}
})();
