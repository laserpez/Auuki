import { equals, exists, empty, first, last, xf, avg, max, toFixed, print, } from './functions.js';
import { kphToMps, mpsToKph, timeDiff, pad } from './utils.js';
import { models } from './models/models.js';
import { ControlMode, } from './ble/enums.js';
import { TimerStatus, EventType, } from './activity/enums.js';

// rises below this fraction of FTP (ramp steps) are not anticipated
const ergLeadMinRise = 0.05;

const timer = new Worker(new URL('./timer.js', import.meta.url), {type: 'module'});

class Watch {
    constructor(args) {
        this.elapsed          = 0;
        this.lapTime          = 0;
        this.stepTime         = 0;

        this.intervalIndex    = 0;
        this.stepIndex        = 0;
        this.intervalDuration = 0;
        this.stepDuration     = 0;
        this.ergLead          = 0;
        this.powerTarget      = 0;
        this.ftp              = 0;
        this.bias             = 100;

        this.state            = 'stopped';
        this.stateWorkout     = 'stopped';
        this.suspended        = false;
        this.suspendedTime    = 0;

        // Distance
        this.intervalType      = 'duration';
        // end Distance

        this.intervals         = [];
        this.textEvents        = [];
        this.textEvent         = '';
        this.workoutType       = "workout";
        this.autoStartCounter  = 3;
        this.autoPauseCounter  = 0;
        this.hasBeenAutoPaused = false;
        this.autoPause         = true;
        this.autoStart         = true;
        this.init();
    }
    init() {
        const self = this;

        // Data subs
        xf.sub('db:elapsed',       elapsed => { self.elapsed       = elapsed; });
        xf.sub('db:lapTime',          time => { self.lapTime       = time; });
        xf.sub('db:stepTime',         time => { self.stepTime      = time; });
        xf.sub('db:intervalDuration', time => { self.lapDuration   = time; });
        xf.sub('db:stepDuration',     time => { self.stepDuration  = time; });
        xf.sub('db:ergLead',          lead => { self.ergLead       = lead; });
        xf.sub('db:powerTarget',     power => { self.powerTarget   = power; });
        xf.sub('db:ftp',               ftp => { self.ftp           = ftp; });
        xf.sub('db:bias',             bias => { self.bias          = bias; });
        xf.sub('db:intervalIndex',   index => { self.intervalIndex = index; });
        xf.sub('db:stepIndex',       index => { self.stepIndex     = index; });
        xf.sub('db:watchStatus',     state => { self.state         = state; });
        xf.sub('db:workoutSuspended', suspended => { self.suspended = suspended; });
        xf.sub('db:suspendedTime',    time => { self.suspendedTime = time; });
        xf.sub('db:workoutStatus',   state => {
            self.stateWorkout = state;

            if(!self.isWorkoutStarted()) {
                self.dispatchTextEvent();
            }

            if(self.isWorkoutDone()) {
                xf.dispatch('watch:lap');
                // reset to slope mode 0% when workout is done
                xf.dispatch('ui:slope-target-set', 0);
                xf.dispatch('ui:mode-set', ControlMode.sim);
                console.log(`Workout done!`);
            }
        });
        xf.sub('db:workout',       workout => {
            self.intervals  = workout.intervals;
            self.textEvents = flattenMessages(self.intervals);
            if(workout.meta.category?.toLowerCase().includes("test")) {
                self.workoutType = "test";
                // force turn off auto pausing for Test Category workouts
                xf.dispatch(`sources`, {autoPause: false});
            } else {
                self.workoutType = "workout";
            }
            console.log(`:workout :type ${self.workoutType}`);
            self.dispatchTextEvent();
        });
        xf.sub('db:power1s', self.onPower1s.bind(this));
        xf.sub('db:sources', self.onSources.bind(this));
        timer.addEventListener('message', self.onTick.bind(self));

        // UI subs
        xf.sub('ui:workoutStart', e => { self.startWorkout();   });
        xf.sub('ui:watchStart',   e => { self.start();          });
        xf.sub('workout:restore', e => { self.restoreWorkout(); });
        xf.sub('ui:watchPause',   e => { self.pause();          });
        xf.sub('ui:watchResume',  e => { self.resume();         });
        xf.sub('ui:workoutSuspend', e => { self.toggleSuspend(); });
        xf.sub('ui:watchLap',     e => { self.lap();            });
        xf.sub('ui:watchBack',    e => { self.back();           });
        xf.sub('ui:watchStop',    e => {
            const stop = confirm('Confirm Stop?');
            if(stop) {
                self.stop();
            }
        });
    }
    isStarted()        { return this.state        === 'started'; };
    isPaused()         { return this.state        === 'paused'; };
    isStopped()        { return this.state        === 'stopped'; };
    isWorkoutStarted() { return this.stateWorkout === 'started'; };
    isWorkoutDone()    { return this.stateWorkout === 'done'; };
    isSuspended()      { return this.suspended; };
    isIntervalType(type) {
        return equals(this.intervalType, type);
    }
    status() {
        return this.state;
    }
    onSources(value) {
        this.autoPause = value.autoPause ?? this.autoPause;
        this.autoStart = value.autoStart ?? this.autoStart;
    }
    onPower1s(power) {
        if(this.autoPause) {
            // suspend keeps recording, even when the rider stops pedaling
            if(power === 0 && this.isStarted() && !this.isSuspended()) {
                this.autoPauseCounter += 1;
            } else {
                this.autoPauseCounter = 0;
            }

            if(this.autoPauseCounter >= 4) {
                this.autoPauseCounter = 0;
                xf.dispatch(`ui:watchPause`);
                this.hasBeenAutoPaused = true;
            }

            if(power > 40 && this.hasBeenAutoPaused) {
                xf.dispatch(`ui:watchResume`);
            }
        }

        if(this.autoStart && this.isStopped()) {
            // check
            if(this.autoStartCounter < 0) return;
            if(this.autoStartCounter === 0) {
                this.autoStartCounter = -1;
                xf.dispatch(`ui:watchStart`);
                xf.dispatch('ui:workoutStart');
                xf.dispatch(`ui:autoStartCounter`, -1);
                return;
            }
            // update
            if(power === 0) {
                this.autoStartCounter = 3;
                xf.dispatch(`ui:autoStartCounter`, this.autoStartCounter);
            }
            if(power > 40) {
                this.autoStartCounter -= 1;
                xf.dispatch(`ui:autoStartCounter`, this.autoStartCounter);
            }
        }
    }
    start() {
        const self = this;
        if(self.isStarted() && !self.isWorkoutStarted()) {
            self.pause();
        } else {
            timer.postMessage('start');
            xf.dispatch('watch:started');

            xf.dispatch('watch:event', {
                timestamp: Date.now(),
                type: EventType.start,
            });
        }
    }
    startWorkout() {
        const self = this;

        // in case of pressing play button during auto start countdown
        this.autoStartCounter = -1;
        xf.dispatch(`ui:autoStartCounter`, -1);

        if(self.isWorkoutStarted() || (
            // check for intervalIndex allows for multiple workouts in one session
            self.isWorkoutDone() && self.intervalIndex > 0
        )) {
            return;
        }

        let intervalTime = 0;
        let stepTime     = 0;

        if(exists(self.intervals)) {
            intervalTime = self.intervals[0]?.duration ?? 0;
            stepTime     = self.intervals[0]?.steps[0].duration ?? 0;

            xf.dispatch('watch:intervalIndex',  0);

            // a fresh workout drops any manual mode override from a previous run
            xf.dispatch('ui:mode-override-reset');

            xf.dispatch('watch:stepIndex', 0);

            xf.dispatch('workout:started');

            xf.dispatch('watch:intervalDuration', intervalTime);
            xf.dispatch('watch:stepDuration',     stepTime);
            xf.dispatch('watch:lapTime',          intervalTime);
            xf.dispatch('watch:stepTime',         stepTime);
        }

        if(exists(self.points)) {
            self.intervalType = 'distance';
        }

        if(!self.isStarted()) {
            self.start();
        }

        self.dispatchTextEvent();
    }
    restoreWorkout() {
        const self = this;

        if(self.isWorkoutStarted()) {
            xf.dispatch('workout:started');
        }
        if(self.isStarted()) {
            self.pause();
        }
    }
    resume() {
        const self = this;
        if(!self.isStarted()) {
            timer.postMessage('start');
            xf.dispatch('watch:started');

            xf.dispatch('watch:event', {
                timestamp: Date.now(),
                type: EventType.start,
            });

            this.hasBeenAutoPaused = false;
        }
    }
    pause() {
        const self = this;
        timer.postMessage('pause');
        xf.dispatch('watch:paused');

        xf.dispatch('watch:event', {
            timestamp: Date.now(),
            type: EventType.stop,
        });
    }
    // Holds the workout at the current position, the timer and the recording
    // go on. A full pause ends the suspension (see the watch:paused reg).
    toggleSuspend() {
        if(!this.isStarted() || !this.isWorkoutStarted()) return;

        xf.dispatch(this.isSuspended() ? 'workout:resumed' : 'workout:suspended');
    }
    stop() {
        const self = this;
        if(self.isStarted() || self.isPaused()) {
            self.hasBeenAutoPaused = false;
            timer.postMessage('stop');

            xf.dispatch('watch:event', {
                timestamp: Date.now(),
                type: EventType.stop,
            });


            if(self.isWorkoutStarted()) {
                xf.dispatch('workout:stopped');
            }

            self.lap();

            // should be called after event and lap are created
            xf.dispatch('watch:stopped');

            if(exists(self.intervals)) {
                xf.dispatch('watch:intervalIndex', 0);
                xf.dispatch('watch:stepIndex',     0);
            }
            xf.dispatch('watch:elapsed', 0);
            xf.dispatch('watch:lapTime', 0);
        }
    }
    onTick() {
        const self   = this;
        let elapsed  = self.elapsed + 1;
        let lapTime  = self.lapTime;
        let stepTime = self.stepTime;

        if(self.isSuspended()) {
            xf.dispatch('watch:suspendedTime', self.suspendedTime + 1);
            xf.dispatch('watch:elapsed', elapsed);
            return;
        }

        if(self.isWorkoutStarted() && !equals(self.stepTime, 0)) {
            lapTime  -= 1;
            stepTime -= 1;
        } else {
            lapTime  += 1;
        }

        if(equals(lapTime, 4) && stepTime > 0) {
            xf.dispatch('watch:beep', 'interval');
        }
        xf.dispatch('watch:elapsed',  elapsed);
        xf.dispatch('watch:lapTime',  lapTime);
        xf.dispatch('watch:stepTime', stepTime);

        if(self.isWorkoutStarted() &&
           self.ergLead > 0 &&
           equals(stepTime, self.ergLead)) {
            self.leadPowerTarget();
        }

        if(self.isWorkoutStarted() &&
           (stepTime <= 0) &&
            this.isIntervalType('duration')) {

            self.step();
        }

        // stepTime is written before stepIndex, so choose the message after step()
        self.dispatchTextEvent();
    }
    dispatchTextEvent() {
        let message = '';

        if(this.isWorkoutStarted() && exists(this.intervals) && !empty(this.intervals)) {
            const second = workoutSecond(
                this.intervals,
                this.intervalIndex,
                this.stepIndex,
                this.stepDuration,
                this.stepTime,
            );
            message = messageAt(this.textEvents, second);
        }

        if(equals(message, this.textEvent)) return;

        this.textEvent = message;
        xf.dispatch('watch:workoutTextEvent', message);
    }
    // Anticipates only rising power steps: the trainer needs a couple of
    // seconds to reach the setpoint, falling edges are left on time.
    leadPowerTarget() {
        const self      = this;
        const intervals = self.intervals;
        const steps     = intervals[self.intervalIndex]?.steps;
        if(!exists(steps)) return;

        let nextStep = steps[self.stepIndex + 1];
        if(!exists(nextStep)) {
            nextStep = intervals[self.intervalIndex + 1]?.steps[0];
        }
        const power = nextStep?.power;
        if(!exists(power) || exists(nextStep.slope)) return;

        const current = steps[self.stepIndex]?.power;
        if(!exists(current)) return;

        // ramps are expanded in small steps: only big jumps get anticipated
        const rise = models.ftp.toAbsolute(power, self.ftp) -
                     models.ftp.toAbsolute(current, self.ftp);
        if(rise < self.ftp * ergLeadMinRise) return;

        const target = Math.round(models.ftp.toAbsolute(power, self.ftp) * self.bias / 100);
        xf.dispatch('ui:power-target-set', target);
    }
    lap() {
        const self = this;

        if(self.isWorkoutStarted()) {
            let i             = self.intervalIndex;
            let s             = self.stepIndex;
            let intervals     = self.intervals;
            let moreIntervals = i < (intervals.length - 1);

            if(moreIntervals) {
                i += 1;
                s  = 0;

                self.nextInterval(intervals, i, s);
                self.nextStep(intervals, i, s);
            } else {
                xf.dispatch('workout:done');
            }
        } else {
            xf.dispatch('watch:lap');
            xf.dispatch('watch:lapTime', 0);
        }
    }
    step() {
        const self        = this;
        let i             = self.intervalIndex;
        let s             = self.stepIndex;
        let intervals     = self.intervals;
        let steps         = intervals[i].steps;
        let moreIntervals = i < (intervals.length  - 1);
        let moreSteps     = s < (steps.length - 1);

        if(moreSteps) {
            s += 1;
            self.nextStep(intervals, i, s);
        } else if (moreIntervals) {
            i += 1;
            s  = 0;

            self.nextInterval(intervals, i, s);
            self.nextStep(intervals, i, s);
        } else {
            xf.dispatch('workout:done');
        }
    }
    nextInterval(intervals, intervalIndex, stepIndex) {
        if(exists(intervals[intervalIndex].duration)) {
            return this.nextDurationInterval(intervals, intervalIndex, stepIndex);
        }
        return undefined;
    }
    nextStep(intervals, intervalIndex, stepIndex) {
        if(this.isDurationStep(intervals, intervalIndex, stepIndex)) {
            this.intervalType = 'duration';
            return this.nextDurationStep(intervals, intervalIndex, stepIndex);
        }
        return undefined;
    }
    back() {
        const self = this;

        if(self.isWorkoutStarted()) {
            let i         = self.intervalIndex;
            let s         = 0;
            let intervals = self.intervals;

            if(self._backTimer) {
                // second press within window → go to previous interval
                clearTimeout(self._backTimer);
                self._backTimer = null;

                if((i - 1) >= 0) {
                    i -= 1;
                }
            } else {
                // first press → restart current interval, arm timer for second press
                self._backTimer = setTimeout(() => { self._backTimer = null; }, 500);
            }

            self.nextInterval(intervals, i, s);
            self.nextStep(intervals, i, s);
        } else {
            xf.dispatch('watch:lap');
            xf.dispatch('watch:lapTime', 0);
        }
    }

    isDurationStep(intervals, intervalIndex, stepIndex) {
        return exists(intervals[intervalIndex].steps[stepIndex].duration);
    }
    nextDurationInterval(intervals, intervalIndex, stepIndex) {
        const intervalDuration = this.intervalsToDuration(intervals, intervalIndex);
        const stepDuration     = this.intervalsToStepDuration(intervals, intervalIndex, stepIndex);
        this.dispatchInterval(intervalDuration, intervalIndex);
    }
    nextDurationStep(intervals, intervalIndex, stepIndex) {
        const stepDuration = this.intervalsToStepDuration(intervals, intervalIndex, stepIndex);
        this.dispatchStep(stepDuration, stepIndex);
    }
    intervalsToDuration(intervals, intervalIndex) {
        return intervals[intervalIndex].duration;
    }
    intervalsToStepDuration(intervals, intervalIndex, stepIndex) {
        const steps = intervals[intervalIndex].steps;
        return steps[stepIndex].duration;
    }
    dispatchInterval(intervalDuration, intervalIndex) {
        xf.dispatch('watch:intervalDuration', intervalDuration);
        xf.dispatch('watch:lapTime',          intervalDuration);
        xf.dispatch('watch:intervalIndex',    intervalIndex);
        xf.dispatch('watch:lap');
    }
    dispatchStep(stepDuration, stepIndex) {
        xf.dispatch('watch:stepDuration', stepDuration);
        xf.dispatch('watch:stepTime',     stepDuration);
        xf.dispatch('watch:stepIndex',    stepIndex);
        xf.dispatch('watch:step');
    }
}

// These regs have access to the global db state and can mutate it
xf.reg('watch:intervalDuration', (time, db) => db.intervalDuration = time);
xf.reg('watch:stepDuration',   (time, db) => db.stepDuration     = time);
xf.reg('watch:lapTime',        (time, db) => db.lapTime          = time);
xf.reg('watch:stepTime',       (time, db) => db.stepTime         = time);
xf.reg('watch:workoutTextEvent', (message, db) => {
    db.workoutTextEvent = message;
});
xf.reg('watch:intervalIndex', (index, db) => db.intervalIndex    = index);
xf.reg('watch:stepIndex',     (index, db) => {
    db.stepIndex         = index;
    const intervalIndex  = db.intervalIndex;
    const powerTarget    = db.workout.intervals[intervalIndex].steps[index].power;
    const slopeTarget    = db.workout.intervals[intervalIndex].steps[index].slope;
    const cadenceTarget  = db.workout.intervals[intervalIndex].steps[index].cadence;
    const distanceTarget = db.workout.intervals[intervalIndex].steps[index].distance;

    if(exists(slopeTarget)) {
        xf.dispatch('ui:slope-target-set', slopeTarget);
        if(!equals(db.mode, ControlMode.sim)) {
            xf.dispatch('watch:mode-set', ControlMode.sim);
        }
    }
    if(exists(distanceTarget)) {
        xf.dispatch('ui:distance-target-set', distanceTarget);
    }
    if(exists(cadenceTarget) && cadenceTarget !== undefined) {
        if(typeof cadenceTarget === 'number') {
            xf.dispatch('ui:cadence-target-set', {min: cadenceTarget - 5, max: cadenceTarget + 5});
        } else if(typeof cadenceTarget === 'object' && exists(cadenceTarget.min) && exists(cadenceTarget.max)) {
            xf.dispatch('ui:cadence-target-set', cadenceTarget);
        } else {
            console.warn(':watch :stepIndex :cadenceTarget :invalid-format', cadenceTarget);
            xf.dispatch('ui:cadence-target-set', 0);
        }
    } else {
        xf.dispatch('ui:cadence-target-set', 0);
    }
    if(exists(powerTarget)) {
        xf.dispatch('ui:power-target-set', Math.round(models.ftp.toAbsolute(powerTarget, db.ftp) * db.bias / 100));
        if(!exists(slopeTarget) && !equals(db.mode, ControlMode.erg)) {
            xf.dispatch('watch:mode-set', ControlMode.erg);
        }
    } else {
        xf.dispatch('ui:power-target-set', 0);
    }
});
xf.reg('workout:started', (x, db) => { db.workoutStatus = 'started'; db.bias = 100; });
xf.reg('workout:stopped', (x, db) => {
    db.workoutStatus    = 'stopped';
    db.workoutSuspended = false;
});
xf.reg('workout:done',    (x, db) => {
    db.workoutStatus    = 'done';
    db.workoutSuspended = false;
});
xf.reg('workout:suspended',   (x, db) => db.workoutSuspended = true);
xf.reg('workout:resumed',     (x, db) => db.workoutSuspended = false);
xf.reg('watch:suspendedTime', (time, db) => db.suspendedTime = time);
xf.reg('watch:started',   (x, db) => {
    db.watchStatus = 'started';
    if(db.lapStartTime === false) {
        db.lapStartTime = Date.now(); // if first lap
    }
});
xf.reg('watch:paused',  (x, db) => {
    db.watchStatus      = 'paused';
    db.workoutSuspended = false;
});
xf.reg('watch:stopped', (x, db) => db.watchStatus = 'stopped');

xf.reg('watch:elapsed', models.session.elapsed);
xf.reg('watch:lap', models.session.lap);
xf.reg('watch:event', models.session.event);

const defaultDuration = 10;

function flattenMessages(intervals) {
    const textEvents = [];

    if(!exists(intervals) || empty(intervals)) return textEvents;

    let cursor = 0;

    for(let i = 0; i < intervals.length; i++) {
        const steps = intervals[i].steps ?? [];

        for(let s = 0; s < steps.length; s++) {
            const step = steps[s];

            if(!exists(step.duration)) continue;

            const messages = step.messages ?? [];

            for(let m = 0; m < messages.length; m++) {
                const textEvent = messages[m];

                if(!exists(textEvent.offset)) continue;

                const start    = cursor + textEvent.offset;
                const duration = exists(textEvent.duration) ? textEvent.duration : defaultDuration;

                textEvents.push({
                    start,
                    end: start + duration,
                    message: textEvent.message,
                });
            }

            cursor += step.duration;
        }
    }

    return textEvents;
}


function workoutSecond(intervals, intervalIndex, stepIndex, stepDuration, stepTime) {
    if(!exists(intervals) || empty(intervals)) return 0;

    let cursor = 0;

    for(let i = 0; i < intervalIndex; i++) {
        const steps = intervals[i]?.steps ?? [];

        for(let s = 0; s < steps.length; s++) {
            if(exists(steps[s].duration)) cursor += steps[s].duration;
        }
    }

    const steps = intervals[intervalIndex]?.steps ?? [];

    for(let s = 0; s < stepIndex; s++) {
        if(exists(steps[s]) && exists(steps[s].duration)) {
            cursor += steps[s].duration;
        }
    }

    if(exists(stepDuration)) {
        cursor += stepDuration - stepTime;
    }

    return cursor;
}

function messageAt(textEvents, second) {
    let message = '';

    if(!exists(textEvents) || empty(textEvents)) return message;

    for(let i = 0; i < textEvents.length; i++) {
        const textEvent = textEvents[i];

        if(second >= textEvent.start && second < textEvent.end) {
            message = textEvent.message;
        }
    }

    return message;
}

const watch = new Watch();

export { watch };
