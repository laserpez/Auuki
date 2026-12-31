import { xf, exists } from '../functions.js';
import { ControlMode, } from '../ble/enums.js';

function Keyboard() {

    const isKeyUp    = (code) => code === 'ArrowUp';
    const isKeyDown  = (code) => code === 'ArrowDown';
    const isKeyE     = (code) => code === 'KeyE';
    const isKeyR     = (code) => code === 'KeyR';
    const isKeyS     = (code) => code === 'KeyS';
    const isKeyG     = (code) => code === 'KeyG';
    const isKeyL     = (code) => code === 'KeyL';
    const isKeyB     = (code) => code === 'KeyB';
    const isKeySpace = (code) => code === 'Space';

    window.addEventListener('keydown', onKeydown.bind(this));

    function onKeydown(e) {
        let keyCode = e.keyCode;
        let code = e.code;

        if(e.isComposing ||
            keyCode === 229 ||
            e.ctrlKey ||
            e.altKey ||
            exists(e.target.form)) {
            return;
        }

        if(e.shiftKey) {
            if(isKeyUp(code)) {
                e.preventDefault();
                xf.dispatch('key:shift-up');
            }
            if(isKeyDown(code)) {
                e.preventDefault();
                xf.dispatch('key:shift-down');
            }
            return;
        }

        if(isKeyUp(code)) {
            e.preventDefault();
            xf.dispatch('key:up');
        }
        if(isKeyDown(code)) {
            e.preventDefault();
            xf.dispatch('key:down');
        }
        // it's a toggle: ignore a held key and Cmd+S
        if(isKeyS(code) && !e.repeat && !e.metaKey) {
            xf.dispatch('key:s');
        }
        if(isKeyG(code)) {
            xf.dispatch('key:g');
        }
        if(isKeyR(code)) {
            xf.dispatch('key:r');
        }
        if(isKeyE(code)) {
            xf.dispatch('key:e');
        }
        if(isKeyL(code)) {
            xf.dispatch('key:l');
        }
        if(isKeyB(code)) {
            xf.dispatch('key:b');
        }
        if(isKeySpace(code)) {
            e.preventDefault();
            xf.dispatch('key:space');
        }
    }
}


function KeyboardControls() {
    let mode = ControlMode.erg;
    xf.sub('db:mode', x => mode = x);

    let watchStatus = 'stopped';
    xf.sub('db:watchStatus', x => watchStatus = x);

    // Modes Inc/Dec
    xf.sub('key:up', e => {
        if(mode === ControlMode.erg) {
            xf.dispatch('ui:power-target-inc');
        }
        if(mode === ControlMode.resistance) {
            xf.dispatch('ui:resistance-target-inc');
        }
        if(mode === ControlMode.sim) {
            xf.dispatch('ui:slope-target-inc');
        }
    });
    xf.sub('key:down', e => {
        if(mode === ControlMode.erg) {
            xf.dispatch('ui:power-target-dec');
        }
        if(mode === ControlMode.resistance) {
            xf.dispatch('ui:resistance-target-dec');
        }
        if(mode === ControlMode.sim) {
            xf.dispatch('ui:slope-target-dec');
        }
    });

    // Bias
    xf.sub('key:shift-up', e => {
        xf.dispatch('ui:bias-inc');
    });
    xf.sub('key:shift-down', e => {
        xf.dispatch('ui:bias-dec');
    });

    // Modes
    xf.sub('key:e', e => {
        xf.dispatch('ui:mode-set', ControlMode.erg);
    });
    xf.sub('key:r', e => {
        xf.dispatch('ui:mode-set', ControlMode.resistance);
    });
    xf.sub('key:g', e => {
        xf.dispatch('ui:mode-set', ControlMode.sim);
    });

    // Watch
    xf.sub('key:space', e => {
        if(watchStatus === 'paused' || watchStatus === 'stopped') {
            xf.dispatch('ui:watchStart');
            xf.dispatch('ui:workoutStart');
        } else {
            xf.dispatch('ui:watchPause');
        }
    });
    xf.sub('key:s', e => {
        xf.dispatch('ui:workoutSuspend');
    });
    xf.sub('key:l', e => {
        xf.dispatch('ui:watchLap');
    });
    xf.sub('key:b', e => {
        xf.dispatch('ui:watchBack');
    });
}

Keyboard();
KeyboardControls();

export { Keyboard, KeyboardControls };
