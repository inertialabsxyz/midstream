/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The network id to ask the wallet for: undeployed (local), preview, preprod or mainnet. */
  readonly VITE_NETWORK_ID?: string;
  /** Optional: an indexer to use in place of the indexer of the wallet. */
  readonly VITE_INDEXER_URI?: string;
  readonly VITE_INDEXER_WS_URI?: string;
  /** The private vault contract on VITE_NETWORK_ID. On a public network the app uses only this; on the devnet the user can change it in Settings. */
  readonly VITE_CONTRACT_ADDRESS?: string;
  /**
   * Optional: the token colors (comma-separated, 64 hex digits each) that a
   * payee accepts on VITE_NETWORK_ID. The user can change them in Settings.
   */
  readonly VITE_ACCEPTED_TOKENS?: string;
  /** Optional: names of shielded tokens, JSON: [{ "colorHex": "…", "name": "…", "symbol": "…", "decimals": 6 }]. */
  readonly VITE_TOKEN_LIST?: string;
  /**
   * Optional, test networks only: the demo token contract on VITE_NETWORK_ID
   * (make deploy-token-<network>). The app then shows "Get test tokens".
   */
  readonly VITE_TEST_TOKEN_ADDRESS?: string;
}
