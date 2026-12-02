// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";

interface IOriginSettlerRefund {
    function refund(bytes32 orderId) external;
}

/// @title RefundRelay (origin chain)
/// @notice Receives SnapfillRefunder's callback and calls `OriginSettler.refund()`.
///         Holds no tokens and has no special rights on OriginSettler: `refund()` is open to anyone,
///         enforces the deadline and grace period itself, and always pays the order's own user.
///         Only callbacks delivered by Reactive's callback proxy on behalf of SnapfillRefunder are
///         accepted, and a refund that is not (or no longer) allowed is caught, so the callback never
///         reverts (a reverting callback is still billed).
contract RefundRelay is AbstractCallback {
    IOriginSettlerRefund public immutable ORIGIN_SETTLER;

    event AutoRefunded(bytes32 indexed orderId);
    event RefundSkipped(bytes32 indexed orderId, bytes reason);

    constructor(IPayable callbackProxy_, address refunder_, address originSettler_)
        payable
        AbstractCallback(callbackProxy_, refunder_)
    {
        ORIGIN_SETTLER = IOriginSettlerRefund(originSettler_);
    }

    /// @param refunder_ Overwritten by Reactive Network with the requesting reactive contract's address.
    function refundExpired(address refunder_, bytes32 orderId)
        external
        onlyServiceProvider
        onlyCallbackSender(refunder_)
    {
        try ORIGIN_SETTLER.refund(orderId) {
            emit AutoRefunded(orderId);
        } catch (bytes memory reason) {
            emit RefundSkipped(orderId, reason);
        }
    }

    /// @notice Settles any outstanding debt to the callback proxy from this contract's balance.
    function coverDebt() external {
        _coverDebt();
    }
}
