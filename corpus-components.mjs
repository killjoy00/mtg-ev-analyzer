// Component revisions extend inventory independently of the frozen model.
import modelVersions from './model-versions.json' with {type:'json'};
export const TRADITIONAL_COMPONENT_VERSION='traditional-premier-v3-v1';
export const TRADITIONAL_PHASE2_COMPONENT_VERSION='traditional-premier-v3-phase2-v1';
export const FROZEN_CONTEXT_MODEL_VERSION='strong-player-colour-stage-v3';
export const TRADITIONAL_V4_PHASE2_COMPONENT_VERSION='traditional-premier-v4-phase2-v1';
export const V4_CONTEXT_MODEL_VERSION='strong-player-colour-stage-v4';
export const TRADITIONAL_GATE_VERSION='traditional-puzzle-quality-v1';

export const CUBE_TRADITIONAL_COMPONENT_VERSION='traditional-cube-p2p7-v3-v1';
export const CUBE_TRADITIONAL_V4_COMPONENT_VERSION='traditional-cube-p2p7-v4-v1';
export const TRADITIONAL_V5_PHASE2_COMPONENT_VERSION='traditional-premier-v5-phase2-v1';
export const CUBE_TRADITIONAL_V5_COMPONENT_VERSION='traditional-cube-p2p7-v5-v1';
// Owner-approved restricted window for a new regular set whose late picks
// (P1P7-P1P8) failed the unchanged gates; only P1P1-P1P6 can serve.
export const TRADITIONAL_V5_P1P6_COMPONENT_VERSION='traditional-premier-v5-p1p6-v1';
export const V5_CONTEXT_MODEL_VERSION=modelVersions.v5.model_version;
export const V5_PARENT_CORPUS_VERSION=modelVersions.v5.corpus_version;
// v6 rescoring scores each environment on its approved window only:
// regular P1P1-P1P8, FRA P1P1-P1P6, Cube P1P2-P1P7.
export const TRADITIONAL_V6_PHASE2_COMPONENT_VERSION='traditional-premier-v6-phase2-v1';
export const TRADITIONAL_V6_P1P6_COMPONENT_VERSION='traditional-premier-v6-p1p6-v1';
export const CUBE_TRADITIONAL_V6_COMPONENT_VERSION='traditional-cube-p2p7-v6-v1';
export const V6_CONTEXT_MODEL_VERSION=modelVersions.v6.model_version;
export const V6_PARENT_CORPUS_VERSION=modelVersions.v6.corpus_version;
// v7 (issue #1863) carries every Live v6 Traditional component to the v7
// parent on the same approved window, rescored by J (stored probabilities;
// awards through the v4 Map B rule). Inert until the v7 corpus is staged.
export const TRADITIONAL_V7_PHASE2_COMPONENT_VERSION='traditional-premier-v7-phase2-v1';
export const TRADITIONAL_V7_P1P6_COMPONENT_VERSION='traditional-premier-v7-p1p6-v1';
export const CUBE_TRADITIONAL_V7_COMPONENT_VERSION='traditional-cube-p2p7-v7-v1';
export const V7_CONTEXT_MODEL_VERSION=modelVersions.v7.model_version;
export const V7_PARENT_CORPUS_VERSION=modelVersions.v7.corpus_version;
// The v7 corpus is staged from the database alone, so the checked-in baseline
// (corpus/draft-run/catalog.json) stays the v10 registry it was derived from.
export const checkedInBaselineVersion=version=>version===V7_PARENT_CORPUS_VERSION?V6_PARENT_CORPUS_VERSION:version;
export const V7_COMPONENT_CARRY=Object.freeze({
 [TRADITIONAL_V6_PHASE2_COMPONENT_VERSION]:TRADITIONAL_V7_PHASE2_COMPONENT_VERSION,
 [TRADITIONAL_V6_P1P6_COMPONENT_VERSION]:TRADITIONAL_V7_P1P6_COMPONENT_VERSION,
 [CUBE_TRADITIONAL_V6_COMPONENT_VERSION]:CUBE_TRADITIONAL_V7_COMPONENT_VERSION,
});

const COMPONENT_MODELS=Object.freeze({
 [TRADITIONAL_COMPONENT_VERSION]:FROZEN_CONTEXT_MODEL_VERSION,
 [TRADITIONAL_PHASE2_COMPONENT_VERSION]:FROZEN_CONTEXT_MODEL_VERSION,
 [CUBE_TRADITIONAL_COMPONENT_VERSION]:FROZEN_CONTEXT_MODEL_VERSION,
 [TRADITIONAL_V4_PHASE2_COMPONENT_VERSION]:V4_CONTEXT_MODEL_VERSION,
 [CUBE_TRADITIONAL_V4_COMPONENT_VERSION]:V4_CONTEXT_MODEL_VERSION,
 [TRADITIONAL_V5_PHASE2_COMPONENT_VERSION]:V5_CONTEXT_MODEL_VERSION,
 [CUBE_TRADITIONAL_V5_COMPONENT_VERSION]:V5_CONTEXT_MODEL_VERSION,
 [TRADITIONAL_V5_P1P6_COMPONENT_VERSION]:V5_CONTEXT_MODEL_VERSION,
 [TRADITIONAL_V6_PHASE2_COMPONENT_VERSION]:V6_CONTEXT_MODEL_VERSION,
 [TRADITIONAL_V6_P1P6_COMPONENT_VERSION]:V6_CONTEXT_MODEL_VERSION,
 [CUBE_TRADITIONAL_V6_COMPONENT_VERSION]:V6_CONTEXT_MODEL_VERSION,
 [TRADITIONAL_V7_PHASE2_COMPONENT_VERSION]:V7_CONTEXT_MODEL_VERSION,
 [TRADITIONAL_V7_P1P6_COMPONENT_VERSION]:V7_CONTEXT_MODEL_VERSION,
 [CUBE_TRADITIONAL_V7_COMPONENT_VERSION]:V7_CONTEXT_MODEL_VERSION,
});
export const modelVersionForComponent=v=>COMPONENT_MODELS[v]||null;
export const supportedComponent=v=>Boolean(modelVersionForComponent(v));

export function approvedTraditionalSource(p) {
 if(modelVersionForComponent(p?.corpus_version)===V5_CONTEXT_MODEL_VERSION &&
    p?.parent_corpus_version!==V5_PARENT_CORPUS_VERSION)return false;
 if(modelVersionForComponent(p?.corpus_version)===V6_CONTEXT_MODEL_VERSION &&
    p?.parent_corpus_version!==V6_PARENT_CORPUS_VERSION)return false;
 if(modelVersionForComponent(p?.corpus_version)===V7_CONTEXT_MODEL_VERSION &&
    p?.parent_corpus_version!==V7_PARENT_CORPUS_VERSION)return false;
 if(p?.set_id==='powered-cube')return [CUBE_TRADITIONAL_COMPONENT_VERSION,CUBE_TRADITIONAL_V4_COMPONENT_VERSION,CUBE_TRADITIONAL_V5_COMPONENT_VERSION,CUBE_TRADITIONAL_V6_COMPONENT_VERSION,CUBE_TRADITIONAL_V7_COMPONENT_VERSION].includes(p?.corpus_version)&&p.pick_number>=2&&p.pick_number<=7;
 if([TRADITIONAL_V5_P1P6_COMPONENT_VERSION,TRADITIONAL_V6_P1P6_COMPONENT_VERSION,TRADITIONAL_V7_P1P6_COMPONENT_VERSION].includes(p?.corpus_version))return p.pick_number>=1&&p.pick_number<=6;
 return [TRADITIONAL_COMPONENT_VERSION,TRADITIONAL_PHASE2_COMPONENT_VERSION,TRADITIONAL_V4_PHASE2_COMPONENT_VERSION,TRADITIONAL_V5_PHASE2_COMPONENT_VERSION,TRADITIONAL_V6_PHASE2_COMPONENT_VERSION,TRADITIONAL_V7_PHASE2_COMPONENT_VERSION].includes(p?.corpus_version)&&p.pick_number>=1&&p.pick_number<=8;
}
