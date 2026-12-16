// Reviewed, exact shipped bundle releases. A third-party manifest cannot
// attest that its OS-account worker is pure merely by declaring automation.
const reviewed=Object.freeze({
  'local.json-normalizer/format@1.1.1':'c6875bcea7fa59d1fa51772864bfdcced53a433bb7501cd0d29748638d2856dc'
});
export function supportsLocalDirect(command){
  return !!command&&!command.io.input&&command.runtime==='javascript'&&
    Object.hasOwn(reviewed,command.plugin+'/'+command.command+'@'+command.version)&&
    reviewed[command.plugin+'/'+command.command+'@'+command.version]===command.digest;
}
