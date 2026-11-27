import { pipeline, env } from '@huggingface/transformers';
env.cacheDir = './.models';
const t=Date.now();
const fe = await pipeline('feature-extraction', process.argv[2], { dtype: 'q8' });
const o = await fe(['hello world','data engineer with spark'], { pooling: 'cls', normalize: true });
console.log(process.argv[2], o.dims, (Date.now()-t)+'ms');
