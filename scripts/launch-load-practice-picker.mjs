import assert from 'node:assert/strict';

// Set checkboxes live in the dialog. The form also contains unrelated filters.
export async function choosePracticeSets(page,count){
  const form=page.locator('#practice-sets');
  await form.locator('[data-open-sets]').click();
  const dialog=page.locator('dialog.cp-set-dialog[open]');
  const choices=dialog.locator('input[name="set"]');
  await dialog.locator('[data-clear-sets]').click();
  assert.ok(Number.isInteger(count)&&count>0&&await choices.count()>=count,'Insufficient practice sets');
  for(let i=0;i<count;i++)await choices.nth(i).check();
  assert.equal(await dialog.locator('input[name="set"]:checked').count(),count);
  await dialog.getByRole('button',{name:'Done',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  return form.locator('[data-start]');
}
