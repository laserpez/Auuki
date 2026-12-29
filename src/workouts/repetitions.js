import { equals, exists } from '../functions.js';

// Finds the repeated blocks in a flat list of intervals.
//
// The planned workouts of Intervals.icu declare their repeats, and those are
// used as they are. The .zwo files come with the repeats already unrolled to a
// list of SteadyState, so there they have to be detected.

function stepIntensity(step) {
    return step.power || step.slope || 0;
}

function intensity(interval) {
    const steps = interval.steps;
    return steps.reduce((acc, step) => acc + stepIntensity(step), 0) / steps.length;
}

// text events and cadence can change between the repetitions of a block
function signature(interval) {
    const steps = interval.steps.map((s) => [s.duration, s.distance, s.power, s.slope]);
    return JSON.stringify([interval.duration, steps]);
}

// intervals: [Interval], -> [{index: Int, count: Int, text: String?} | undefined]
function toRepetitions(intervals) {
    const declared = intervals.map((interval) => interval.repetition);
    return declared.some(exists) ? declared : detectRepetitions(intervals);
}

function detectRepetitions(intervals) {
    const signatures  = intervals.map(signature);
    const intensities = intervals.map(intensity);
    const length      = intervals.length;
    const res         = new Array(length).fill(undefined);

    // how many intervals after the first block keep repeating it
    function matching(start, size) {
        let i = start + size;
        while(i < length && !exists(res[i]) && equals(signatures[i], signatures[i - size])) {
            i += 1;
        }
        return i - (start + size);
    }

    // a block can't start with its own recovery
    function isBlock(start, size) {
        const block = intensities.slice(start, start + size);
        return res.slice(start, start + size).every((x) => !exists(x)) &&
               block[0] > Math.min(...block);
    }

    function mark(minBlocks) {
        for(let size = 2; size < length; size++) {
            for(let start = 0; start + size < length; start++) {
                const matched = matching(start, size);
                if(matched < size - 1 || !isBlock(start, size)) continue;

                const total  = size + matched;
                const blocks = Math.floor(total / size);
                // the last repetition may come without its recovery
                const count  = blocks + (equals(total % size, size - 1) ? 1 : 0);

                if(blocks < minBlocks || count < 2) continue;

                const end = Math.min(start + count * size, start + total);
                for(let i = start; i < end; i++) {
                    res[i] = {index: Math.floor((i - start) / size), count};
                }
                start = end - 1;
            }
        }
    }

    // shorter blocks go first, so in nested sets the inner repeat is counted
    mark(2);
    mark(1);

    return res;
}

export { toRepetitions };
