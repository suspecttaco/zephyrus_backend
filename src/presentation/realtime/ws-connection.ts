import type { RealtimeConnection, SendOutcome } from "../../application/realtime/realtime-types.js";

const OPEN = 1;
const CLOSED = 3;
const SLOW_CLIENT_CODE = 1013;

// Subconjunto de WebSocket que usa el adaptador: permite probarlo sin abrir sockets.
export interface WsLike {
    readonly readyState: number;
    readonly bufferedAmount: number;
    send(payload: string, callback: (error?: Error) => void): void;
    close(code: number, reason: string): void;
    terminate(): void;
}

export class WsConnection implements RealtimeConnection {
    constructor(
        readonly userId: string,
        readonly tokenId: string,
        private readonly socket: WsLike,
        private readonly maxBufferedBytes: number,
    ) {}

    send(payload: string): SendOutcome {
        if (this.socket.readyState === CLOSED) return "closed";
        if (this.socket.readyState !== OPEN) return "skipped";
        if (this.socket.bufferedAmount > this.maxBufferedBytes) {
            this.socket.close(SLOW_CLIENT_CODE, "client too slow");
            return "skipped";
        }
        this.socket.send(payload, (error) => {
            if (error) this.socket.terminate();
        });
        return "sent";
    }

    close(code: number, reason: string): void {
        if (this.socket.readyState === OPEN) this.socket.close(code, reason);
    }
}
