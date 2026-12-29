// Synthetic regression and timing check for opt-in Metal wide GEMM.
#include "ggml.h"
#include "ggml-backend.h"
#include "ggml-alloc.h"
#include "ggml-metal.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>
#include <stdexcept>
#include <random>

struct Result { double ms; std::vector<float> out; };
Result run(ggml_backend_t backend, ggml_type type, int K, int M, int N, int batch, bool misaligned, bool wide,
           const std::vector<char>& weights, const std::vector<float>& input) {
    if(wide) setenv("ANIMA_METAL_WIDE_MM","1",1); else unsetenv("ANIMA_METAL_WIDE_MM");
    auto *ctx=ggml_init({ggml_tensor_overhead()*64+ggml_graph_overhead(),nullptr,true});
    auto *w=ggml_new_tensor_2d(ctx,type,K,M);
    ggml_tensor *x,*backing;
    if(misaligned) {
        backing=ggml_new_tensor_1d(ctx,GGML_TYPE_F32,int64_t(K)*N+1);
        x=ggml_view_2d(ctx,backing,K,N,K*sizeof(float),sizeof(float));
    } else {
        x=backing=ggml_new_tensor_3d(ctx,GGML_TYPE_F32,K,N,batch);
    }
    auto *y=ggml_mul_mat(ctx,w,x);
    auto *sentinel=ggml_new_tensor_1d(ctx,GGML_TYPE_I32,4096);
    ggml_set_output(sentinel);
    auto *gf=ggml_new_graph(ctx);ggml_build_forward_expand(gf,y);
    auto buffer=ggml_backend_alloc_ctx_tensors(ctx,backend);
    if(!buffer) throw std::runtime_error("allocation");
    // Ensure the sentinel really follows the output in the same buffer.
    const uintptr_t y_end = reinterpret_cast<uintptr_t>(y->data) + ggml_nbytes(y);
    const uintptr_t sentinel_start = reinterpret_cast<uintptr_t>(sentinel->data);
    if (sentinel->buffer != y->buffer || sentinel_start < y_end ||
        sentinel_start-y_end >= ggml_backend_buffer_get_alignment(buffer))
        throw std::runtime_error("sentinel must immediately follow the output");
    ggml_backend_tensor_set(w,weights.data(),0,weights.size());
    if(misaligned) ggml_backend_tensor_set(backing,input.data(),sizeof(float),input.size()*sizeof(float));
    else ggml_backend_tensor_set(backing,input.data(),0,input.size()*sizeof(float));
    std::vector<int32_t> pattern(4096,0x5a5a5a5a),got(4096);
    ggml_backend_tensor_set(sentinel,pattern.data(),0,pattern.size()*sizeof(int32_t));
    auto compute=[&]{
        if(ggml_backend_graph_compute(backend,gf)!=GGML_STATUS_SUCCESS) throw std::runtime_error("compute");
        ggml_backend_synchronize(backend);
        ggml_backend_tensor_get(sentinel,got.data(),0,got.size()*sizeof(int32_t));
        if(got!=pattern) throw std::runtime_error("sentinel corrupted");
    };
    for(int i=0;i<2;i++) compute();
    std::vector<double> times;
    for(int i=0;i<5;i++){
        auto start=std::chrono::steady_clock::now();
        compute();
        times.push_back(std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-start).count());
    }
    std::sort(times.begin(),times.end());Result r{times[2],std::vector<float>(size_t(M)*N*batch)};
    ggml_backend_tensor_get(y,r.out.data(),0,ggml_nbytes(y));ggml_backend_buffer_free(buffer);ggml_free(ctx);return r;
}
int main(){
 auto backend=ggml_backend_metal_init();if(!backend)return 2;
 std::mt19937 rng(12345);std::normal_distribution<float> norm(0,0.1f);
 for(auto cfg:std::vector<std::vector<int>>{
    {GGML_TYPE_Q4_K,2048,2048,1024,1,0},{GGML_TYPE_Q4_K,2048,8192,1024,1,0},
    {GGML_TYPE_Q6_K,8192,2048,1024,1,0},{GGML_TYPE_Q6_K,2048,2048,1024,1,0},
    {GGML_TYPE_Q4_K,256,192,576,1,0},{GGML_TYPE_Q6_K,768,64,512,1,0},
    {GGML_TYPE_Q4_K,1024,2048,544,1,0},{GGML_TYPE_Q4_K,1024,2048,511,1,0},
    {GGML_TYPE_Q4_K,1024,2048,512,2,0},{GGML_TYPE_Q4_K,1024,2048,512,1,1}
 }){
    auto type=(ggml_type)cfg[0];int K=cfg[1],M=cfg[2],N=cfg[3],batch=cfg[4];bool misaligned=cfg[5];
    std::vector<float> raw(size_t(K)*M),input(size_t(K)*N*batch);
    for(auto &v:raw)v=norm(rng);for(auto &v:input)v=norm(rng);
    std::vector<char>w(ggml_row_size(type,K)*M);ggml_quantize_chunk(type,raw.data(),w.data(),0,M,K,nullptr);
    auto a=run(backend,type,K,M,N,batch,misaligned,false,w,input);
    auto b=run(backend,type,K,M,N,batch,misaligned,true,w,input);
    auto c=run(backend,type,K,M,N,batch,misaligned,false,w,input);
    if(a.out!=b.out || a.out!=c.out) throw std::runtime_error("output mismatch");
    bool eligible=N%64==0 && N>=512 && batch==1 && !misaligned;
    printf("PASS %s K=%d M=%d N=%d batch=%d misaligned=%d %s median baseline %.3f/%.3f ms wide %.3f ms exact & sentinel OK\n",
      ggml_type_name(type),K,M,N,batch,misaligned,eligible?"wide":"fallback",a.ms,c.ms,b.ms);fflush(stdout);
 }
 ggml_backend_free(backend);
}
