#!/bin/bash
cd "$(dirname "$0")"
VARIANT=v1 CONC=8 node launch_leg.mjs >> logs/leg_b_v1.log 2>&1
VARIANT=prep CONC=7 node launch_leg.mjs >> logs/leg_b_prep.log 2>&1
