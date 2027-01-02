"""Small synthetic fixtures; no model downloads or GPU required."""
import hashlib, json, re, struct, tempfile, unittest, sys
from unittest.mock import patch
from pathlib import Path
import numpy as np
import prepare_kirazuri as prep

class Converter(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup); self.root = Path(self.temp.name)

    def test_hash_and_output_guard(self):
        p = self.root/'fixture'; p.write_bytes(b'abc')
        prep.verify(p, hashlib.sha256(b'abc').hexdigest())
        with self.assertRaises(ValueError): prep.verify(p,'0'*64)
        out = self.root/prep.OUT_NAME
        prep.check_output(out)
        out.write_bytes(b'keep')
        with self.assertRaises(ValueError): prep.check_output(out)
        self.assertEqual(out.read_bytes(),b'keep');out.unlink()
        out.symlink_to(self.root/'does-not-exist')
        with self.assertRaises(ValueError): prep.check_output(out)
        with self.assertRaises(ValueError): prep.check_output(self.root/'other.gguf')

    def test_failed_converter_leaves_no_output_or_scratch(self):
        out=self.root/prep.OUT_NAME; cli=self.root/'cli';cli.write_bytes(b'fake');cli.chmod(0o700)
        argv=['prepare','--base',str(cli),'--turbo-lora',str(cli),'--reference',str(cli),'--sd-cli',str(cli),'--output',str(out)]
        def fake_merge(base,lora,dest,reference):dest.write_bytes(b'fake')
        def fake_run(args,check):Path(args[-1]).write_bytes(b'fake candidate')
        with patch.object(sys,'argv',argv), patch.object(prep,'verify'), patch.object(prep,'merge',side_effect=fake_merge), patch.object(prep.subprocess,'run',side_effect=fake_run), patch.object(prep,'tensor_layout',side_effect=[{'x':([1],0)},{'y':([1],0)}]):
            with self.assertRaisesRegex(ValueError,'layout differs'):prep.main()
        self.assertFalse(out.exists());self.assertEqual(list(self.root.iterdir()),[cli])

    def make_gguf(self,p,prefix):
        def st(s): b=s.encode();return struct.pack('<Q',len(b))+b
        p.write_bytes(b'GGUF'+struct.pack('<IQQ',3,1,0)+st(prefix+'blocks.0.weight')+struct.pack('<IQQIQ',2,4,2,12,0))

    def test_layout_and_quant_rules(self):
        p=self.root/'r.gguf';q=self.root/'q.gguf';self.make_gguf(p,''); self.make_gguf(q,prep.CANDIDATE_PREFIX)
        self.assertEqual(prep.tensor_layout(p,counts={12:1}),prep.tensor_layout(q,prefix=prep.CANDIDATE_PREFIX,counts={12:1}))
        with self.assertRaises(ValueError): prep.tensor_layout(q,counts={12:1})
        with self.assertRaises(ValueError): prep.tensor_layout(p,prefix=prep.CANDIDATE_PREFIX,counts={12:1})
        with self.assertRaises(ValueError): prep.tensor_layout(p,counts={14:1})
        rules = dict(x.rsplit('=',1) for x in prep.quant_rules({'blocks.0.weight':([2,4],14),'norm.weight':([2],0),'final_layer.weight':([2],30)}).split(','))
        self.assertEqual([t for expr,t in rules.items() if re.search(expr,prep.CANDIDATE_PREFIX+'blocks.0.weight')],['q6_K'])

    def st(self,p,tensors):
        at=0;head={};blobs=[]
        for name,arr in tensors.items():
            arr=np.array(arr,dtype='<f4');raw=(arr.view('<u4')>>16).astype('<u2').tobytes();head[name]={'dtype':'BF16','shape':list(arr.shape),'data_offsets':[at,at+len(raw)]};at+=len(raw);blobs.append(raw)
        raw=json.dumps(head).encode();p.write_bytes(struct.pack('<Q',len(raw))+raw+b''.join(blobs))
    def test_chunked_numeric_merge(self):
        b=self.root/'b';l=self.root/'l';out=self.root/'o';k='net.blocks.0.weight';stem='lora_unet_blocks_0'
        base=np.array([[1.,2.],[3.,4.]],dtype=np.float32);down=np.array([[1.,2.]],dtype=np.float32);up=np.array([[2.],[3.]],dtype=np.float32)
        self.st(b,{k:base});self.st(l,{stem+'.lora_down.weight':down,stem+'.lora_up.weight':up,stem+'.alpha':2.})
        prep.merge(b,l,out,{'blocks.0.weight':([2,2],12)},adapter_count=1)
        with out.open('rb') as f:
            h,off=prep.safe_header(f);f.seek(off);actual=np.frombuffer(f.read(),dtype='<f4').reshape(2,2)
        np.testing.assert_array_equal(actual,base+up@down*2)
        self.st(l,{stem+'.lora_down.weight':down,stem+'.lora_up.weight':np.array([[np.inf],[3.]]),stem+'.alpha':2.})
        with self.assertRaisesRegex(ValueError,'non-finite'):prep.merge(b,l,self.root/'bad',{'blocks.0.weight':([2,2],12)},adapter_count=1)

if __name__=='__main__':unittest.main()
