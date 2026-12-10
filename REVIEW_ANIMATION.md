# Animation review findings (Fable) — client/src/animation.js

Verified by running loadAssets/createAnimator in Node against the real GLBs. Harness scripts: scratchpad `harness.mjs`, `t1.mjs`–`t9.mjs` in
/private/tmp/claude-501/-Users-nehamjain/2c19a41a-cec6-4b67-af89-f75170da6ba6/scratchpad/ (reuse them to verify fixes). Line numbers are as of the 11:32 animation.js.

## HIGH
1. **Additive lean/look applied twice** (381-382, 386-412). three's PropertyMixer only writes a bone when the blended value changed; `_additive()` premultiplies in place, so on frames where animT didn't change (online 30 Hz snaps at 60 Hz render; 120 Hz displays) the additive stacks. Measured head yaw alternating 44° / 109–131°. Fix: keep per-bone `pre` and `post` quats; after mixer.update, if bone.quaternion.equals(post) copy `pre` back, else store into `pre`; apply additive; store `post`.
2. **stripRootMotion unit-rescale heuristic levitates players** (94). Rescales hips Y whenever clip mean hips Y differs >35% from rest — true for any low clip. fall ×1.63–1.75 (body hovers 0.6–0.75 m), gk dives ×1.55–1.67 (hips peak 1.90 m, landed body hovers ~0.3 m), slide/celebrate/tackle borderline per rig. Fix: delete the heuristic; use manifest `positionScale` (or only trigger at ratio > 20×).
3. **Jog/sprint clips are 3-cycle, non-looping, veering clips used as 1-cycle loops** (364, 371, 595-597). Seam gap 0.33 m (jog) / 0.60 m (sprint) → pop every 1.3–2 s. Walk (1 cycle) and jog (3 cycles) share one normalised phase → out-of-step mush between 1.5 and 3.9 m/s. "Sprint" authored speed is 4.38 m/s (jog 3.94); RATE_MAX 1.5 caps matched speed at 6.57 m/s → 22% foot slip at 8.4 m/s. Jog clip crabs 17° with hips yaw wandering. Fix: single-cycle seamless clips with mean heading removed (asset agent is producing these; manifest will carry `cycles` and `speed`); advance phase in cycles not clip lengths; real sprint clip ≥7.5 m/s.
4. **Visual yaw limiter fights sim facing during actions** (172-177, 185). Sim turns kicker at 16 rad/s and snaps facing on tackle/slide; client caps yaw by locomotion speed (3 rad/s at 5.5 m/s). Yaw error at contact: 50° (5.5 m/s, 90° turn), 140° (180° turn). Fix: sim already rate-limits facing in locomote — client should only lightly smooth; during one-shots use ≥16 rad/s.
5. **Idle clip rotates body away from sim facing**: outfield idle pelvis yaw offset mean 38°, range −12..81°; GK idle constant 25°. Fix: subtract hips mean yaw at prepareClip (and limit wander), or use a neutral idle (asset agent is generating one).

## MEDIUM
6. **One-shots freeze then cut; restarts pop** (315, 326-332, 376). L.t only updates while active → fade-out is a frozen pose. Sim durations much shorter than clips: header cut airborne (state ends at 0.5 s, hips 1.56 m; contact at 0.25 s is before apex), gk_throw not in CONTACT_SIM (release during wind-up, cut at 1.0 s), dive/slide/fall/receive at the 2.5× clamp, tackle cut in crouch. `_animRestarted()` result discarded → second kick pops. Fix: client-owned clock per layer (set from animT on restart, advance by dt, soft resync if drift > 50 ms, keep advancing through fade-out, let jump/dive/slide play to a recovery marker); crossfade from a second action instance on restart; add gk_throw release to CONTACT_SIM. (Sim agent will also expose per-state durations matched to clips — see manifest durations.)
7. **Stepped one-shot playback**: animT rounded to 0.01 and not interpolated; online it advances every 33 ms = 83 ms of clip per step at 2.5× → ~12 poses/s. Fixed by the client clock from #6.
8. **Shared clips use absolute hips Y across rigs with different leg lengths** (117, 610, 591-599). Rest hips: home_a 100.2 cm, home_b 106.0, away_a 96.5, away_b 98.4, GKs 103.7/105.0. Feet sink ~7 cm (home_b, GKs) or float ~4.5 cm (away_a). Fix: scale hips Y by target rest Y / source rest Y (read source from the anim file's Hips node rest), plus a simple foot-ground clamp / two-bone foot IK.
9. **Slow walking double-counts speed** (359-364): below 1.48 m/s idle/walk blend already scales stride, then rate is scaled again → 26% slip at 1.0 m/s, 57% at 0.6. Fix: rate = speed / (weight-scaled authored speed).
10. **Lean/head-look not gated during one-shots / ground states** (237, 382-404): up to −16° spine lean added on a shot; slide start acceleration spike drives pitch to clamp; head yaw becomes head roll in dives/falls. Fix: multiply lean and look by (1 − oneShotWeight); zero for slide/fall/dive/celebrate; clamp total neck+head vs the clip pose.
11. **Online buffer** (net.js 58, 62-64): stamps snapshots with arrival time (jitter → slip), never extrapolates (players run on the spot then jump). Fix: interpolate on server `s.t` with estimated clock offset; allow 50–100 ms extrapolation then decay velocity to 0.

## LOW
12. Mirror path is dead code now (real left/right dives). If kept, prefer mirrorMode 'tracks' (track mirror verified correct, 1.9 cm worst error).
13. Per-frame cost (263, 348-352, 380, 388, 393-401, 411): ~200 short-lived objects/frame, two full updateMatrixWorld(true) per player, frustumCulled=false on all skinned meshes, lazy layer creation (prepareClip hitch on first kick). Fix: scratch objects, prebuilt chains, prewarm layers at load, generous static bounding spheres instead of disabling culling.
14. GK `idle` and `gk_idle` are the same clip with independent phases → self cross-blend out of phase. Share one phase.

Checked and fine: SkeletonUtils clone + clip sharing, action caching, facing angle wrap, axis conventions/quat order in `_applyModelRot`, contact-warp maths, baseScale.

## Realism upgrades beyond bugs
1. Proper locomotion set: single-cycle seamless walk/jog/run/sprint with true authored speeds (1.5/3/5.5/7.5+), plus start/stop/plant-and-turn.
2. Directional locomotion: strafe/backpedal clips blended by angle between velocity and facing (jockeying defenders, shuffling keepers).
3. Layered actions: lower/upper-body layers or running-kick clips so a pass at 5 m/s isn't a standing kick gliding; choose kicking foot by ball side + stride phase.
4. Foot IK + ground lock: plant-foot pinning in kicks, stance-foot lock in locomotion, pelvis height correction.
5. Play-out & recovery: animator owns one-shot timing; get-up/landing/follow-through; inertial blending instead of linear fades; per-player idle/stride variation.
