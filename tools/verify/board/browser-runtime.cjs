'use strict';
// 使用项目依赖或调用方明确配置的模块路径，避免绑定开发者的用户目录。
let playwright;
try{playwright=require('playwright');}catch(error){
  if(process.env.PLAYWRIGHT_MODULE_PATH)playwright=require(process.env.PLAYWRIGHT_MODULE_PATH);
  else throw Error('界面验证需要 Playwright：在 tools/verify 运行 npm install，或设置 PLAYWRIGHT_MODULE_PATH。',{cause:error});
}

async function openBoardMode(page){
  await page.locator('#workspaceModeMenu').evaluate(menu=>menu.classList.remove('hidden'));
  await page.locator('#menuBoard').click();
}

module.exports={...playwright,openBoardMode};
