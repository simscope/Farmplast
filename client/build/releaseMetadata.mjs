import {execFileSync} from 'node:child_process'

export function releaseMetadata({env=process.env,readCommit=()=>execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim(),now=()=>new Date()}={}){
  const applicationCommit=env.VERCEL_GIT_COMMIT_SHA || env.FARMPLAST_SOURCE_COMMIT || readCommit()
  if(!/^[a-f0-9]{40}$/.test(applicationCommit || ''))throw Error('A complete Git commit is required for a traceable Farmplast build')
  return {schema:1,repository:'simscope/Farmplast',branch:'main',applicationCommit,builtAt:now().toISOString()}
}

export function releaseMetadataPlugin(options){
  let metadata
  const current=()=>metadata ||= releaseMetadata(options)
  return {name:'farmplast-release-metadata',apply:'build',config(){
    return {define:{'import.meta.env.VITE_FARMPLAST_RELEASE_COMMIT':JSON.stringify(current().applicationCommit)}}
  },generateBundle(){
    this.emitFile({type:'asset',fileName:'version.json',source:JSON.stringify(current())+'\n'})
  }}
}
