// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title OrderLib
/// @notice Shared order format for SNAPFILL. The order ID is a hash of every term of the order, so the
///         origin and destination settlers derive the same ID independently. A fill that changes any
///         term (amount, recipient, token, chain, deadline) produces a different ID that matches no
///         open order, and is never repaid.
library OrderLib {
    /// @notice Domain tag that keeps SNAPFILL order IDs distinct from any other hash.
    bytes32 internal constant ORDER_DOMAIN = keccak256("SNAPFILL_ORDER_V1");

    struct Order {
        uint256 originChainId; // chain where the user's funds are locked (Base Sepolia)
        address originSettler; // OriginSettler holding the user's funds
        address user; // who opened the order (refunds go here)
        uint256 nonce; // per-user counter on the origin settler
        address inputToken; // token locked on the origin chain
        uint256 inputAmount; // amount locked, paid to the solver on settlement
        uint256 destChainId; // chain where the solver fills (Unichain Sepolia)
        address destSettler; // DestinationSettler that records the fill
        address outputToken; // token the recipient receives on the destination chain
        uint256 outputAmount; // amount the recipient receives
        address recipient; // who receives the output on the destination chain
        uint32 fillDeadline; // unix seconds; fills after this are rejected
    }

    function orderId(Order memory o) internal pure returns (bytes32) {
        return keccak256(abi.encode(ORDER_DOMAIN, o));
    }
}
