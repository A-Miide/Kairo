//! Answers the detection engine's meaning requests: which verses a stretch
//! of speech means, within the whole Bible or a few chapters, and how well a
//! few named verses fit it.

use std::collections::HashMap;
use std::sync::Mutex;

use kairo_bible::{Translation, VerseId};

use crate::embedder::Embedder;
use crate::index::VerseIndex;
use crate::reranker::Reranker;
use crate::SemanticError;

/// Verses each window brings to the shortlist.
const PER_WINDOW: usize = 6;

/// A verse found by meaning.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Found {
    pub verse: VerseId,
    /// Best cosine over the windows.
    pub cos: f32,
    /// The window that found it.
    pub window: usize,
    /// Cross-encoder: the KJV wording, and a modern one.
    pub rerank: Option<f32>,
    pub rerank_modern: Option<f32>,
}

pub struct MeaningService {
    embedder: Embedder,
    index: VerseIndex,
    reranker: Option<Reranker>,
    kjv: Translation,
    /// Modern wordings the cross-encoder reads beside the KJV, first that has the verse.
    modern: Vec<Translation>,
    /// Query vectors already computed (speech windows repeat while a sentence grows).
    cache: Mutex<HashMap<String, Vec<f32>>>,
}

const CACHE_MAX: usize = 4_096;

impl MeaningService {
    pub fn new(embedder: Embedder, index: VerseIndex, reranker: Option<Reranker>, kjv: Translation, modern: Vec<Translation>) -> MeaningService {
        MeaningService { embedder, index, reranker, kjv, modern, cache: Mutex::new(HashMap::new()) }
    }

    pub fn has_reranker(&self) -> bool {
        self.reranker.is_some()
    }

    fn queries(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, SemanticError> {
        let mut cache = self.cache.lock().unwrap();
        let mut missing: Vec<&str> = texts.iter().copied().filter(|t| !cache.contains_key(*t)).collect();
        missing.dedup();
        let vecs = if missing.is_empty() { Vec::new() } else { self.embedder.embed_queries(&missing)? };
        let fresh: HashMap<&str, Vec<f32>> = missing.iter().copied().zip(vecs).collect();
        // Read before the cache may be cleared: clearing it first lost the windows found in it a
        // moment ago, and the lookup below panicked ("no entry found for key"), costing that answer.
        let out: Vec<Vec<f32>> = texts.iter().map(|t| fresh.get(*t).or_else(|| cache.get(*t)).cloned().unwrap_or_default()).collect();
        if cache.len() + fresh.len() > CACHE_MAX {
            cache.clear();
        }
        for (t, v) in fresh {
            cache.insert(t.to_string(), v);
        }
        Ok(out)
    }

    fn kjv_text(&self, v: VerseId) -> &str {
        self.kjv.text(v).unwrap_or("")
    }

    fn modern_text(&self, v: VerseId) -> &str {
        self.modern.iter().find_map(|t| t.text(v)).unwrap_or_else(|| self.kjv_text(v))
    }

    /// The verses the windows mean, best window per verse, with cross-encoder
    /// scores for those of the shortlist at `rerank_from` cosine or above.
    pub fn paraphrase(&self, windows: &[String], limit: usize, rerank_from: f32) -> Result<Vec<Found>, SemanticError> {
        if windows.is_empty() {
            return Ok(Vec::new());
        }
        let texts: Vec<&str> = windows.iter().map(String::as_str).collect();
        let qs = self.queries(&texts)?;
        let mut pool: HashMap<VerseId, (f32, usize)> = HashMap::new();
        for (w, hits) in self.index.search_many(&qs, PER_WINDOW).into_iter().enumerate() {
            for h in hits {
                let e = pool.entry(h.verse).or_insert((h.score, w));
                if h.score > e.0 {
                    *e = (h.score, w);
                }
            }
        }
        let mut top: Vec<Found> = pool.into_iter().map(|(verse, (cos, window))| Found { verse, cos, window, rerank: None, rerank_modern: None }).collect();
        top.sort_by(|a, b| b.cos.total_cmp(&a.cos).then(a.verse.cmp(&b.verse)));
        top.truncate(limit);
        if let Some(rr) = &self.reranker {
            let asked: Vec<usize> = (0..top.len()).filter(|&i| top[i].cos >= rerank_from).collect();
            let mut queries = Vec::with_capacity(asked.len() * 2);
            let mut passages = Vec::with_capacity(asked.len() * 2);
            for &i in &asked {
                let f = &top[i];
                queries.extend([texts[f.window], texts[f.window]]);
                passages.extend([self.kjv_text(f.verse), self.modern_text(f.verse)]);
            }
            let scores = rr.score_pairs(&queries, &passages)?;
            for (n, &i) in asked.iter().enumerate() {
                top[i].rerank = scores.get(2 * n).copied();
                top[i].rerank_modern = scores.get(2 * n + 1).copied();
            }
        }
        Ok(top)
    }

    /// Unit vectors for any texts (sentences of a sermon).
    pub fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, SemanticError> {
        let refs: Vec<&str> = texts.iter().map(String::as_str).collect();
        let mut out = Vec::with_capacity(texts.len());
        for chunk in refs.chunks(32) {
            out.extend(self.embedder.embed_queries(chunk)?);
        }
        Ok(out)
    }

    /// The closest verses in meaning in the whole Bible.
    pub fn search(&self, text: &str, limit: usize) -> Result<Vec<(VerseId, f32)>, SemanticError> {
        let q = self.queries(&[text])?;
        Ok(self.index.search(&q[0], limit).into_iter().map(|h| (h.verse, h.score)).collect())
    }

    /// The closest verses in meaning among `verses`.
    pub fn scoped(&self, text: &str, verses: &[VerseId], limit: usize) -> Result<Vec<(VerseId, f32)>, SemanticError> {
        let q = self.queries(&[text])?;
        Ok(self.index.search_within(&q[0], verses, limit).into_iter().map(|h| (h.verse, h.score)).collect())
    }

    /// How near in meaning each line is to what was said (cosine). A few lines not seen before are read a call, so a long
    /// deck never holds up the verses waiting behind it; the rest are None until their turn.
    pub fn likeness(&self, said: &str, lines: &[String]) -> Result<Vec<Option<f32>>, SemanticError> {
        const NEW_LINES: usize = 16;
        let mut new = 0;
        let known: Vec<bool> = {
            let cache = self.cache.lock().unwrap();
            lines.iter().map(|l| cache.contains_key(l) || { new += 1; new <= NEW_LINES }).collect()
        };
        let texts: Vec<&str> = std::iter::once(said).chain(lines.iter().zip(&known).filter(|(_, k)| **k).map(|(l, _)| l.as_str())).collect();
        let vecs = self.queries(&texts)?;
        let (q, mut rest) = (&vecs[0], vecs[1..].iter());
        Ok(known.iter().map(|k| if *k { rest.next().map(|v| v.iter().zip(q).map(|(a, b)| a * b).sum()) } else { None }).collect())
    }

    /// How well each verse fits the speech: best cosine over the texts, and
    /// the cross-encoder's best over the texts and both wordings.
    pub fn compare(&self, texts: &[String], verses: &[VerseId]) -> Result<Vec<(Option<f32>, Option<f32>)>, SemanticError> {
        let refs: Vec<&str> = texts.iter().map(String::as_str).collect();
        let qs = self.queries(&refs)?;
        let cos: Vec<Option<f32>> = verses.iter().map(|v| qs.iter().map(|q| self.index.score(q, *v)).reduce(f32::max)).collect();
        let rr: Vec<Option<f32>> = match &self.reranker {
            Some(r) if !texts.is_empty() => {
                let (mut queries, mut passages) = (Vec::new(), Vec::new());
                for t in &refs {
                    for v in verses {
                        queries.extend([*t, *t]);
                        passages.extend([self.kjv_text(*v), self.modern_text(*v)]);
                    }
                }
                let scores = r.score_pairs(&queries, &passages)?;
                let per_text = verses.len() * 2;
                (0..verses.len())
                    .map(|n| (0..refs.len()).flat_map(|t| [scores[t * per_text + 2 * n], scores[t * per_text + 2 * n + 1]]).reduce(f32::max))
                    .collect()
            }
            _ => vec![None; verses.len()],
        };
        Ok(cos.into_iter().zip(rr).collect())
    }
}
