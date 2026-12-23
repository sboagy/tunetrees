/** JWT helpers shared by Worker authentication and its test doubles. */
export {
  createRemoteJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  jwtVerify,
} from "jose";
