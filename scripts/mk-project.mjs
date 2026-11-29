// 一次性：在服务器模式创建 DDPM 论文计划用于图谱验证，跑完即删
const base = "http://localhost:3000/api";

async function j(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(`${url} -> ${res.status} ${data.error || ""}`);
  return data.data;
}

let p = await j("POST", "/projects", {
  direction: "Denoising Diffusion Probabilistic Models",
  background: "本科，会 Python",
  goal: "彻底读懂并复现",
  paper: {
    title: "Denoising Diffusion Probabilistic Models",
    authors: ["Jonathan Ho"],
    year: 2020,
    abstract: "We present high quality images generated using denoising diffusion probabilistic models.",
    refs: [
      { title: "Generative Adversarial Nets", year: 2014 },
      { title: "Variational Inference with Normalizing Flows", year: 2018 },
      { title: "Score-Based Generative Modeling", year: 2019 },
    ],
    source: "openalex",
  },
});
p = await j("POST", `/projects/${p.id}/generate`);
console.log("项目:", p.id, "节点:", p.nodes.length);
console.log("ID=" + p.id);
