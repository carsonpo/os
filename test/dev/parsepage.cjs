// Parses every script of a built page as the browser would (module or classic).
const a=require(process.env.ACORN || 'acorn');const h=require('fs').readFileSync(process.argv[2],'utf8');
let bad=0;for(const m of h.matchAll(/<script([^>]*)>([^]*?)<\/script>/g)){if(/application\/json/.test(m[1]))continue;try{a.parse(m[2],{ecmaVersion:'latest',sourceType:/module/.test(m[1])?'module':'script'})}catch(e){bad++;console.log('BAD',e.message,m[2].slice(Math.max(0,e.pos-200),e.pos+60))}}
console.log(bad?'page has errors':'page parses');
