import {expect,test} from './fixture.mjs';
export async function rowAction(page,row,label) {
 try {await expect(row).toBeVisible();} catch (error) {
   const state=await page.evaluate(()=>({
     table:document.querySelectorAll('.el-table__body-wrapper tr').length,
     dialogs:document.querySelectorAll('[role=dialog]').length,
     gated:!!document.querySelector('.workspace-content[aria-busy=true]'),
     authenticated:!!document.querySelector('.sidebar'),
     history:!!document.querySelector('.transfers')
   }));
   test.info().annotations.push({type:'safe-failure',description:'Table state: '+JSON.stringify(state)});
   throw error;
 }
 const primary=row.getByRole('button',{name:label,exact:true});
 if(await primary.isVisible()){try{await primary.click();}catch(error){test.info().annotations.push({type:'safe-failure',description:'Primary diagnostic: requested='+label+'; dialogs='+await page.getByRole('dialog').count()+'; enabled='+await primary.isEnabled()});throw error;}if(label.endsWith('配额'))await expect(page.getByRole('button',{name:'确认',exact:true})).toBeVisible();return;}
 await row.locator('.el-dropdown__caret-button').click();
 const item=page.locator('.el-dropdown-menu').getByRole('menuitem',{name:label,exact:true});try{await expect(item).toBeVisible();}catch(error){test.info().annotations.push({type:'safe-failure',description:'Menu diagnostic: requested='+label+'; matching='+await item.count()+'; expanded='+await row.locator('[aria-expanded="true"]').count()});throw error;}
 // Teleport must actually place the menu above the table and inside the viewport.
 expect(await item.evaluate(element=>{const r=element.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return r.top>=0&&r.bottom<=innerHeight&&!!hit&&element.contains(hit);})).toBe(true);
 await item.click();if(label.endsWith('配额'))await expect(page.getByRole('button',{name:'确认',exact:true})).toBeVisible();
}
export async function closeDialogs(page){for(const button of await page.getByRole('button',{name:'Close this dialog',exact:true}).all())if(await button.isVisible()){await button.click();await expect(button).toBeHidden();}}

// Count actual full-file digest requests, independently of Worker lifetime.
export function countFileDigests(target) {
  return target.addInitScript(() => {
    window.hashRuns = 0;
    window.Worker = class extends window.Worker {
      postMessage(message, ...rest) {
        if (message?.type === 'start') window.hashRuns++;
        super.postMessage(message, ...rest);
      }
    };
  });
}
