# Football Realism Reference (numbers first)
Legend: [S]=sourced from literature, [E]=engineering estimate/consensus (tune by eye). SI units, Y-up.

## 1. Locomotion
| Gait | Speed m/s | Stride length m | Stride freq Hz (steps/s) | Notes |
|---|---|---|---|---|
| Walk | 1.4-1.7 | 0.75 | 1.9 | match avg walk ~1.5 |
| Jog | 2.5-3.5 (3.0) | 1.2 | 2.5 | |
| Run | 4.5-6.0 (5.5) | 1.8 | 3.0 | HSR threshold >=5.5 m/s (20 km/h) [S] |
| High-speed | 6.0-6.9 | 2.1 | 3.1 | |
| Sprint | 7.0-8.5 | 2.3-2.5 | 3.3-3.6 | sprint threshold >=6.9 m/s (25 km/h) [S] |
| Elite top | 9.0-10.0 | 2.6-2.8 | 3.7-3.8 | Match-recorded peaks 9.5-10.1 m/s (Mbappe/Haaland-class); typical pro max 8.5-9.0; amateur ~8.9 [S] |
- Anim sync: playback_rate = ground_speed / authored_clip_speed (stride-length based). Per-step cycle time = 1/freq: walk 0.53s, jog 0.40s, run 0.33s, sprint 0.28s (full L+R cycle 2x).
- Stride length ~ speed / freq; roughly stride = 0.4*speed + 0.6 (m) up to 2.7 cap [E].
- Accel: 0-5 m: 1.0-1.1 s; 0-10 m: 1.75-1.9 s; 0-20 m: 2.9-3.1 s; 0-30 m: 4.0-4.2 s (fast pro). Peak accel 4.5-6 m/s^2 from standing, falls linearly to 0 near vmax. Model: v(t)=vmax*(1-exp(-t/tau)), tau~1.1-1.3 s (vmax 8.5) [E, matches sprint-test data].
- Game-friendly accel: 5.5 m/s^2 jog->run, 3 m/s^2 above 6 m/s, zero at vmax.
- Decel: max braking 5-8 m/s^2 (elite hard braking up to -8); sprint -> stop ~ 6-8 m, 1.2-1.5 s. Decel threshold for "high" = -3 m/s^2 [S]. Decel is ~1.5-2x accel capability.
- Matches: ~10-11 km/player (90 min). Time split: standing/walk ~60% of time, jog ~30%, run ~7%, HSR+sprint ~3-5% of time. Distance: sprint <5% of total (150-300 m/match; wide mids ~290 m, CBs ~120 m); HSR 600-1000 m [S]. Typical sprint 10-20 m, 1.5-3 s; ~20-40 sprints/match; ~8x more maximal accels than sprints [S]. Avg speed over match ~1.8 m/s (6.5 km/h) incl. standing.
- Turning (yaw rate cap vs speed) [E]: standing pivot 600-720 deg/s; walk 360; jog 220-270 deg/s; run 140-180; sprint 60-90 deg/s (min turn radius at sprint ~6-8 m; jog ~2-3 m; walk ~0.5 m). Lateral accel cap ~ 7-9 m/s^2 (v^2/r), so r_min = v^2/8: 8 m/s -> 8 m; 5 -> 3 m; 3 -> 1.1 m. Cuts of 45-90 deg need entry speed <= 4-5 m/s or ~0.3-0.5 s speed loss.
- Lean: forward trunk lean at accel start 35-45 deg (drive phase), -> 10-15 deg at upright sprint, ~5-8 at jog, ~0-3 walk. Forward lean ~ atan(a/g) for linear accel (5 m/s^2 -> 27 deg whole-body). Cornering lean (roll into turn) = atan(v^2/(r g)): at lateral 8 m/s^2 ~ 39 deg; practical visual cap 20-30 deg. Smooth lean with ~0.1-0.15 s time constant.
- Off-ball spacing: opponent marker 1.5-3 m (tight 1 m near ball/box, 5-10 m zonal); teammates in possession 10-25 m from ball carrier, passing options 8-30 m; pressing player closing at 2-3 m before tackle; defensive line spacing 8-12 m between lines, outfield player-to-player ~10-15 m; team compactness length ~30-40 m.

## 2. Dribbling
- Touch rate: jog dribble ~1 touch per 1.5-2 steps (~1.2-1.8 touches/s); sprint dribble ~1 touch per 3-4 strides (~0.9-1.2 touches/s, ball pushed 3-5 m ahead). Close control ~2-3 touches/s in tight space. Pro avg ~1 touch per ~2.4 s in match (possession-wise) [E].
- Ball gap from feet (ball center to foot): walk/slow 0.3-0.5 m; jog 0.6-1.2 m; sprint 2-4 m after push (ball speed = player speed + 2-3 m/s kick, ball slower than player between touches; touch imparts v_ball ~ v_player + 2-4 m/s, decays by rolling friction).
- Dribble speed penalty: max ~ 90-95% of free sprint (7.5-8 vs 8.5 m/s).

## 3. Kicking
- Run-up: 3-5 steps (pass 1-3), approach angle 30-45 deg to ball line (45 deg max ball speed, 30 shank speed) [S]. Plant foot 0.1-0.25 m beside ball (~15-25 cm lateral), toe pointing at target, slightly behind ball center (0-10 cm).
- Timing: backswing ~0.12-0.2 s, plant -> contact ~0.08-0.12 s (power) / 0.05-0.08 pass; foot-ball contact 8-12 ms (0.008-0.012 s) [S]; follow-through 0.2-0.3 s. Total kick anim 0.5-0.7 s (power), 0.3-0.45 (pass).
- Foot speed at impact: pass 10-15 m/s; driven shot 20-24; elite power 25-28 m/s. Ball/foot ratio 1.2-1.4 (instep power) ; ~1.1-1.2 (inside-foot).
- Ball speeds [S: instep 18-35 m/s]:
  - Short ground pass 8-14 m/s (10 typ); ball dies ~ 0.5 m/s at 25-30 m range.
  - Medium pass 15-20; long pass/switch 22-30 (flighted 25-32).
  - Through ball 12-18.
  - Cross 18-25 m/s, apex 4-9 m.
  - Driven shot 25-30; power shot 30-35 m/s (108-126 km/h); pro avg shot ~26 m/s; record ~ 38 m/s.
  - Goal kick/GK punt 25-32 m/s; free kick 25-33 m/s.
- Spin: curled shot/free kick 5-10 rev/s (300-600 rpm; typical 8 rev/s ~480 rpm); roughly 10 rev/s extremes (Roberto Carlos ~ 10 rev/s); knuckle 0-0.5 rev/s; driven ~2-3 rev/s topspin/none; pass backspin/topspin ~1-3 rev/s; lofted backspin 3-6 rev/s. Spin axis vertical for curl (side lateral deviation 2-4 m over 25 m).
- Launch angles: ground pass 0-3 deg; driven shot 5-12; power shot 8-15; chip 35-50 deg at 10-16 m/s (range 10-20 m); lob 40-55 deg at 20-27 m/s; cross 25-40 deg; long diagonal 30-40 (45 = max range ~ 55-65 m w/ drag at 30 m/s); free kick over wall 15-22 deg; clearance 30-45.
- Kick accuracy noise: angular error sigma 1-3 deg at pass, 3-6 deg shot; power-accuracy tradeoff.
- First touch: cushion = foot/body retreats 0.1-0.2 m over ~0.1 s, absorbs 70-90% of incoming speed; resulting touch leaves ball 0.3-1.5 m away (good), 2-3 m (heavy). Ground pass at 12 m/s controlled to <3 m/s within 0.15 s. Trap window: ball within 1.0-1.5 m of foot; ball height <1.2 m (foot/thigh/chest 0.3-1.3 m). Bad touch error radius scales with ball speed (0.05 * v m) and pressure. Control animation 0.4-0.6 s with decel of player ~30%.

## 4. Heading and tackles
- Header: jump takeoff 0.25-0.35 s before contact; jump height 0.4-0.6 m vertical (elite 0.7-0.8), hangtime 0.6-0.7 s total, reach head height ~2.3-2.6 m (standing head 1.75-1.9 m). Header contact ~ 10 ms; ball speed after: pass-headers 8-15 m/s, power header on goal 15-25 m/s (outbound = ~1.0-1.2x incoming + head swing 5-8 m/s). Neck/torso swing wind-up 0.15-0.2 s. Diving header 0.6-0.8 s, ~1.5-2 m horizontal.
- Standing tackle (block/poke): reach 1.0-1.2 m, leg extension 0.2-0.3 s, recovery 0.3 s.
- Slide tackle: initiation at 2-3 m from target at run speed 5-7 m/s; slide distance 2.5-4 m (up to 5 at sprint); duration 0.8-1.2 s total (0.15 s drop, ~0.5-0.7 s slide, 0.4-0.5 s get-up); friction decel on grass ~ 4-6 m/s^2 (mu ~0.5-0.6) ; leg reach ~1.5-1.8 m from body center; player vulnerable/out of play ~1.2-1.5 s. Tackle contact window 0.1-0.15 s.
- Shoulder charge: contact within 1 m, speed delta transfer; stumble 0.5-0.8 s.

## 5. Goalkeepers
- Reaction (visual->motor) 0.15-0.25 s (elite 0.15-0.20; penalty save reaction >0.25 s typically means GK must guess early, ~ 0.3-0.4 s decision). Add 0.1-0.2 s for ball tracking/read of deflections. Penalty: ball ~25 m/s reaches goal in ~0.45 s.
- Dive: takeoff push 0.1-0.15 s; flight 0.5-0.8 s (side dive, ~0.6 typical); peak lateral speed 4-6 m/s; hand reach from spot: 2.0-2.5 m laterally standing (arm span ~2 m + 0.5 m torso lean) ; dive max reach ~3.0-3.7 m laterally, upper corner reach ~2.5-3.0 m height; goal width 7.32 m (half 3.66), height 2.44 m. Recovery to feet 0.6-1.0 s. Dive animation total 1.2-1.6 s.
- Set stance: feet shoulder-width (0.5-0.6 m), knees 20-30 deg bent, torso lean forward 10-20 deg, weight on balls of feet, hands at hip/waist height ~0.8-1.1 m, palms forward; small split-step on shot (hop 0.05-0.1 s) before dive.
- Positioning: on the angle bisecting shooter-goal posts, ~1.0-2.5 m off the line when ball outside box, comes out to 4-6 m for 1v1 (narrows angle, spread/block), ~0.5-1 m at set penalty; moves laterally with shuffle 2.5-3.5 m/s (sidestep). Sweeper keeper to 15-25 m for through balls (run speed up to 7 m/s). Cross claiming reach ~2.9-3.2 m height (jump with catch), punch 2.7-3.0 m.
- Save/catch: ball speed <12 m/s catchable cleanly; >20 m/s parry. Parry deflection direction random ±25 deg.

## 6. Ball physics (FIFA size 5)
- Mass 0.410-0.450 kg (use 0.43); circumference 0.68-0.70 m; radius 0.110 m (0.111); diameter 0.22 m; pressure 0.6-1.1 atm gauge; moment of inertia I = (2/3) m r^2 (thin shell) = 0.0035 kg m^2 [S].
- Air density 1.2 kg/m^3; area A = pi r^2 = 0.038 m^2.
- Drag F = 0.5 rho Cd A v^2. Cd = 0.25 (v>~12 m/s, post-crisis, Re > 2.5e5) ; Cd ~0.45-0.5 at v<~7-8 m/s (pre-crisis, Re <1.5e5); drag crisis transition 8-12 m/s; use Cd = 0.47 below 8, smooth blend to 0.22-0.25 above 12 m/s [S: Goff, Asai, Alam]. Fall off with modern balls ~0.2-0.25 (knuckle instabilities near 10-14 m/s).
- Magnus F = 0.5 rho Cl A v^2 (perp. to v x omega). Cl ~ 1.2*S for spin parameter S = r*omega/v up to S~0.3 (Cl = 0.2-0.35 for S = 0.15-0.3); saturate Cl <= 0.35 [S]. Example: 30 m/s, 8 rev/s -> S = 0.11*50/30 = 0.18, Cl ~ 0.2. Spin decay ~ 5-10%/s (use 0.1/s).
- Restitution: FIFA drop test (2 m) rebound 1.35-1.55 m => e ~0.82-0.88 on steel; on grass e ~0.55-0.65 [S arxiv 1408.4225]. Lower e at high impact speed (~0.7 at 3 m/s -> ~0.5 at 15 m/s). Tangential friction mu 0.4-0.6; first bounce loses ~25% horizontal speed.
- Rolling resistance: Crr 0.015-0.03 short pro pitch, 0.03-0.06 long/dry grass (decel = Crr*g ~0.15-0.6 m/s^2 pure rolling). Practical: sliding phase mu 0.25-0.4 until rolling (v=r*omega), then ~0.6-1.2 m/s^2 decel incl. grass drag [E]; tune so a 20 m/s ball travels ~45-55 m. Wet pitch: halve.
- Time to stop: ball at 10 m/s rolls ~ 30-40 m, ~7-9 s (pro dry pitch).
- Pitch: 105 x 68 m typical (FIFA 100-110 x 64-75); goal 7.32 x 2.44 m; penalty area 40.32 x 16.5 m; goal area 18.32 x 5.5; penalty spot 11 m; center circle r 9.15 m; corner arc r 1 m; wall 9.15 m.
- Player: height 1.75-1.85 m, mass 75 kg; shoulder width 0.45 m; collision radius ~0.35-0.4 m; ball-foot contact reach 0.3 m.

## 7. TV broadcast camera
- Main camera (tactical/"wide"): position on the halfway line, side stand opposite benches, elevated 12-25 m above pitch (typically 15-20 m), set back ~20-30 m from touchline (distance to pitch center ~ 45-60 m depth incl.). Slightly looking down 12-20 deg pitch angle. Fixed on tripod with pan+tilt+zoom, no translation.
- FOV: broadcast zoom lens; main cam hFOV ~12-20 deg tight, 25-40 deg wide (never full-pitch width). Gameplay-like: hFOV 28-40 deg (vertical 17-23 deg, 16:9). Visible pitch ~35-50 m of length; ball near center with lead room ahead of play (~10-15% frame width). Players ~1/10-1/12 frame height in wide shot.
- Follow dynamics: pan tracks ball with 0.3-0.5 s lag (critically damped, time const ~0.4 s), ball horizontal position within central 40% of frame (dead-zone), faster pan for long passes (ahead-of-ball lead by 1-2 m/s), zoom out when ball/players expand (e.g. counter attacks zoom to cover attackers + last defenders), zoom in at set pieces/goal mouth (hFOV 12-20 deg). Zoom speed gentle: 0.2-0.5 x/s; never jitter; camera holds vertical so horizon horizontal (little roll). Players height on screen ~ 1/10 to 1/12 of frame height in wide shot.
- Other cameras: high behind-goal camera (15-25 m height, 30-40 m behind goal line), 'Cable-cam/Skycam' 8-12 m above, following 3-8 m ahead; low pitch-level cams (1.0-1.5 m) at goal-line/corner flags; tight 'player-cam' on 30-60x lens; reverse-angle on opposite side for replays; tactical high 'Sky view' (30-50 m height, top-down 60-80 deg).
- Replays: 2-3 angles: main wide (slow-mo 0.33-0.5x), tight/low behind goal, reverse/side angle; slow-mo 1/3 speed (120-180 fps source), zoom-in and 2-4 s replay lead-in (start 4-6 s before the event, freeze/mixed wipe). Goal replays: from behind-goal, side, then close-up on scorer. Pre-event frame hold 0.5 s; cuts every 3-8 s in dead ball.
- Game-style cam (FIFA/PES): height 10-18 m, back 20-25 m, pitch 15-25 deg, FOV 35-50 vertical for gameplay readability.

## Sources
- https://pmc.ncbi.nlm.nih.gov/articles/PMC6544375 (sprint/accel demands in match play)
- https://pmc.ncbi.nlm.nih.gov/articles/PMC9968809 (HSR/sprint distances review)
- https://pubmed.ncbi.nlm.nih.gov/25005777/ (accel & sprint profiles elite team)
- https://pmc.ncbi.nlm.nih.gov/articles/PMC3786235 , https://www.jssm.org/jssm-08-230.xml-Fulltext (kick biomechanics, foot/ball speeds, approach angle)
- https://arxiv.org/pdf/1710.02784 (aerodynamics of World Cup balls, Cd/Cl)
- https://arxiv.org/pdf/1408.4225 (variable restitution)
- https://physicstoday.aip.org/quick-study/power-and-spin-in-the-beautiful-game (drag crisis, spin)
- https://www.physics.usyd.edu.au/~cross/TRAJECTORIES/Sports%20Balls.pdf (sports ball trajectories)
- https://shura.shu.ac.uk/15728/1/Kelley%20-%20Creating%20drag%20and%20lift%20curves%20(AM).pdf (drag/lift curves)
- Items marked [E] / unmarked in sections 1, 4, 5, 7 are engineering estimates from general sports-science knowledge, not directly verified by the searches; tune by feel.
