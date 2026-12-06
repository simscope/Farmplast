/* global process */
import { createClient } from '@supabase/supabase-js'
import { createPaTaxLookup } from '../server/paTaxLookup.mjs'
export default async function handler(req, res) {
  const lookup = createPaTaxLookup({ clientForToken: token => createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY, { global:{ headers:{ Authorization:`Bearer ${token}` } }, auth:{ persistSession:false, autoRefreshToken:false } }) })
  const result = await lookup({ method:req.method, authorization:req.headers.authorization, body:req.body })
  res.setHeader('Cache-Control','no-store')
  return res.status(result.status).json(result.body)
}
