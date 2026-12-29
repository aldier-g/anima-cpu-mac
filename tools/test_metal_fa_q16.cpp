#include "ggml.h"
#include "ggml-backend.h"
#include "ggml-alloc.h"
#include "ggml-metal.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include <random>
#include <stdexcept>
int main(int argc,char**argv){
 int n=argc>1?atoi(argv[1]):8892,k=argc>2?atoi(argv[2]):n, pairs=argc>3?atoi(argv[3]):30,warm=argc>4?atoi(argv[4]):60,h=argc>5?atoi(argv[5]):16;
 bool adversarial=argc>6&&atoi(argv[6]);
 bool masked=argc>7&&atoi(argv[7]);
 int hk=argc>8?atoi(argv[8]):h,batch=argc>9?atoi(argv[9]):1;
 auto b=ggml_backend_metal_init();if(!b)return 2;
 auto c=ggml_init({ggml_tensor_overhead()*64+ggml_graph_overhead(),nullptr,true});
 auto q=ggml_new_tensor_4d(c,GGML_TYPE_F32,128,n,h,batch);
 auto kt=ggml_new_tensor_4d(c,GGML_TYPE_F16,128,k,hk,batch);
 auto v=ggml_new_tensor_4d(c,GGML_TYPE_F16,128,k,hk,batch);
 auto mask=masked?ggml_new_tensor_2d(c,GGML_TYPE_F16,k,n):nullptr;
 auto y=ggml_flash_attn_ext(c,q,kt,v,mask,1.f/std::sqrt(128.f),0.f,0.f);
 auto g=ggml_new_graph(c);ggml_build_forward_expand(g,y);
 auto buf=ggml_backend_alloc_ctx_tensors(c,b);if(!buf)return 3;
 std::mt19937 rng(12345);std::normal_distribution<float> norm(0,0.5f);
 auto random=[&](int lo,int hi){float f=norm(rng);return adversarial?std::ldexp(f,lo+int(rng()%unsigned(hi-lo+1))):f;};
 std::vector<float> f(size_t(128)*n*h*batch);
 for(auto &z:f)z=random(-5,2);ggml_backend_tensor_set(q,f.data(),0,ggml_nbytes(q));
 std::vector<ggml_fp16_t> a(size_t(128)*k*hk*batch);
 for(auto &z:a)z=ggml_fp32_to_fp16(random(-5,2));ggml_backend_tensor_set(kt,a.data(),0,ggml_nbytes(kt));
 for(auto &z:a)z=ggml_fp32_to_fp16(random(-10,10));ggml_backend_tensor_set(v,a.data(),0,ggml_nbytes(v));
 a.clear();a.shrink_to_fit();
 if(masked){std::vector<ggml_fp16_t> m(size_t(k)*n);for(size_t i=0;i<m.size();i++)m[i]=ggml_fp32_to_fp16(i%7==0?-8.f:0.f);ggml_backend_tensor_set(mask,m.data(),0,ggml_nbytes(mask));}
 const char* candidate=argc>10?argv[10]:"1";
 auto compute=[&](int mode){
  if(mode)setenv("ANIMA_METAL_FA_Q16",candidate,1);else unsetenv("ANIMA_METAL_FA_Q16");
  auto start=std::chrono::steady_clock::now();
  if(ggml_backend_graph_compute(b,g)!=GGML_STATUS_SUCCESS)throw std::runtime_error("compute");
  ggml_backend_synchronize(b);
  return std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-start).count();
 };
 std::vector<float> ref(f.size());
 compute(0);ggml_backend_tensor_get(y,ref.data(),0,ggml_nbytes(y));
 compute(1);ggml_backend_tensor_get(y,f.data(),0,ggml_nbytes(y));
 size_t diff=0;float mx=0;for(size_t i=0;i<f.size();i++){if(memcmp(&f[i],&ref[i],4))diff++;mx=std::max(mx,std::fabs(f[i]-ref[i]));}
 printf("EXACT n=%d k=%d h=%d adv=%d mask=%d diff=%zu/%zu max_abs=%g\n",n,k,h,adversarial,masked,diff,f.size(),mx);fflush(stdout);
 if(diff)return 4;
 auto end=std::chrono::steady_clock::now()+std::chrono::seconds(warm);
 for(int i=0;std::chrono::steady_clock::now()<end;i++) compute(i%2);
 // Adjacent pairs in balanced AB/BA order; no tensor transfer in measured interval.
 for(int i=0;i<pairs;i++){double t[2];int mode=i%2;t[mode]=compute(mode);t[1-mode]=compute(1-mode);printf("PAIR %d %.3f %.3f\n",i,t[0],t[1]);fflush(stdout);}
 ggml_backend_tensor_get(y,f.data(),0,ggml_nbytes(y));if(memcmp(f.data(),ref.data(),ggml_nbytes(y)))return 5;
 ggml_backend_buffer_free(buf);ggml_free(c);ggml_backend_free(b);
}
