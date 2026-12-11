export interface IssuedToken {
    accessToken: string;
    tokenId: string;
    tokenType: "Bearer";
    expiresIn: number;
    expiresAt: Date;
}

export interface VerifiedToken {
    subject: string;
    tokenId: string;
    issuedAt: Date;
    expiresAt: Date;
}

export interface TokenService {
    sign(subject: string): Promise<IssuedToken>;
    verify(token: string): Promise<VerifiedToken>;
}
