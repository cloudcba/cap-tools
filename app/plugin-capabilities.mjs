import { acceptsHostCsv, automationPorts } from './plugin-contract.mjs';

// A command's contract is not an authorization. The host adds live permissions
// independently, and validates the released bundle again before executing it.
export function commandCapability(plugin, command) {
  const m=plugin.manifest,c=command;
  const filePickers=Object.keys(c.paths??{});
  const reason=m.storage?.sqlite?'plugin-database':c.confirm?'desktop-confirmation':
    filePickers.length?'file-picker':m.ui?.modelChat&&!c.automation?'foreground-model':
    plugin.id==='local.product-art-studio'&&c.id==='save-png'?'desktop-export':
    !c.automation?'not-declared':!['javascript','python'].includes(m.runtime.type)?'not-eligible':null;
  const io=reason?null:automationPorts(c.automation);
  const csv=acceptsHostCsv(io);
  const mode=!io?'desktop-only':!io.input?'standalone':csv?'csv-file':'workflow-only';
  return {id:c.id,title:c.title,runtime:m.runtime.type,mode,io,
    schema:{input:c.inputSchema,output:c.outputSchema},
    requirements:{desktopConfirmation:!!c.confirm,filePicker:filePickers.length>0,pluginDatabase:!!m.storage?.sqlite,managedInput:!!io?.input},
    ...(reason?{reason}:{}),
    access:{cliMode:mode,cliRunnable:mode==='standalone',workflowRole:io?.input?'consumer':io?.output?'producer':'none',
      schedulable:mode==='standalone',desktopCsvSource:csv,cliCsvSource:csv}};
}
