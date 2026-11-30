// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {OrderLib} from "./libraries/OrderLib.sol";

/// @title OriginSettler (Base Sepolia)
/// @notice Users open cross-chain orders here and their input tokens are locked. When a solver fills
///         the order on the destination chain, the SNAPFILL reactive contract on Reactive Network
///         verifies the fill and calls `settle()` through the Reactive callback proxy, releasing the
///         locked tokens to the solver. If nobody fills in time, the user can take a refund.
contract OriginSettler is AbstractCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Open,
        Settled,
        Refunded
    }

    struct OrderState {
        Status status;
        address user;
        address inputToken;
        uint256 inputAmount;
        uint32 fillDeadline;
        uint64 openedAt;
    }

    /// @notice Emitted when an order is opened. The reactive contract subscribes to this event.
    event Open(bytes32 indexed orderId, address indexed user, OrderLib.Order order);

    /// @notice Emitted when a verified fill releases the locked tokens to the solver.
    /// @param fillTxHash Transaction hash of the fill on the destination chain, as seen by Reactive.
    event Settled(
        bytes32 indexed orderId,
        address indexed solver,
        uint256 amount,
        uint256 fillChainId,
        bytes32 fillTxHash,
        uint256 fillBlockNumber,
        uint64 openedAt
    );

    /// @notice Emitted when a settlement callback arrives for an order that is not open
    ///         (already settled, refunded or unknown). Nothing is paid.
    event SettleIgnored(bytes32 indexed orderId, Status status);

    event Refunded(bytes32 indexed orderId, address indexed user, uint256 amount);

    error InvalidOrder();
    error NotRefundable(Status status, uint256 refundableAt);

    /// @notice Delay after the fill deadline before a refund is allowed. It leaves time for a
    ///         settlement callback for a fill made just before the deadline to arrive.
    uint256 public immutable REFUND_GRACE;

    /// @notice Destination settler that orders created here point to.
    address public immutable DEST_SETTLER;

    /// @notice Destination chain that orders created here point to.
    uint256 public immutable DEST_CHAIN_ID;

    mapping(bytes32 => OrderState) public orders;
    mapping(address => uint256) public nonces;

    /// @param callbackProxy_ Reactive callback proxy on this chain.
    /// @param reactive_ SNAPFILL reactive contract on Reactive Network (the only allowed callback sender).
    constructor(
        IPayable callbackProxy_,
        address reactive_,
        uint256 destChainId_,
        address destSettler_,
        uint256 refundGrace_
    ) payable AbstractCallback(callbackProxy_, reactive_) {
        DEST_CHAIN_ID = destChainId_;
        DEST_SETTLER = destSettler_;
        REFUND_GRACE = refundGrace_;
    }

    /// @notice Locks `inputAmount` of `inputToken` and opens an order for a solver to fill.
    function open(
        address inputToken,
        uint256 inputAmount,
        address outputToken,
        uint256 outputAmount,
        address recipient,
        uint32 fillDeadline
    ) external nonReentrant returns (bytes32 orderId) {
        if (
            inputToken == address(0) || outputToken == address(0) || recipient == address(0)
                || inputAmount == 0 || outputAmount == 0 || fillDeadline <= block.timestamp
        ) revert InvalidOrder();

        OrderLib.Order memory order = OrderLib.Order({
            originChainId: block.chainid,
            originSettler: address(this),
            user: msg.sender,
            nonce: nonces[msg.sender]++,
            inputToken: inputToken,
            inputAmount: inputAmount,
            destChainId: DEST_CHAIN_ID,
            destSettler: DEST_SETTLER,
            outputToken: outputToken,
            outputAmount: outputAmount,
            recipient: recipient,
            fillDeadline: fillDeadline
        });
        orderId = OrderLib.orderId(order);

        orders[orderId] = OrderState({
            status: Status.Open,
            user: msg.sender,
            inputToken: inputToken,
            inputAmount: inputAmount,
            fillDeadline: fillDeadline,
            openedAt: uint64(block.timestamp)
        });

        IERC20(inputToken).safeTransferFrom(msg.sender, address(this), inputAmount);

        emit Open(orderId, msg.sender, order);
    }

    /// @notice Reactive callback: pays the solver for a fill the reactive contract has verified.
    /// @param reactive_ Overwritten by Reactive Network with the requesting reactive contract's address.
    /// @dev Idempotent: a repeated or late callback for an order that is not open pays nothing and does
    ///      not revert (a reverting callback is still charged by the proxy).
    function settle(
        address reactive_,
        bytes32 orderId,
        address solver,
        uint256 fillChainId,
        uint256 fillTxHash,
        uint256 fillBlockNumber
    ) external nonReentrant onlyServiceProvider onlyCallbackSender(reactive_) {
        OrderState storage o = orders[orderId];
        if (o.status != Status.Open) {
            emit SettleIgnored(orderId, o.status);
            return;
        }
        o.status = Status.Settled;

        IERC20(o.inputToken).safeTransfer(solver, o.inputAmount);

        emit Settled(
            orderId, solver, o.inputAmount, fillChainId, bytes32(fillTxHash), fillBlockNumber, o.openedAt
        );
    }

    /// @notice Returns the locked tokens to the user if the order was not settled in time.
    ///         Anyone may call it; funds always go to the order's user.
    function refund(bytes32 orderId) external nonReentrant {
        OrderState storage o = orders[orderId];
        uint256 refundableAt = uint256(o.fillDeadline) + REFUND_GRACE;
        if (o.status != Status.Open || block.timestamp <= refundableAt) {
            revert NotRefundable(o.status, refundableAt);
        }
        o.status = Status.Refunded;

        IERC20(o.inputToken).safeTransfer(o.user, o.inputAmount);

        emit Refunded(orderId, o.user, o.inputAmount);
    }

    /// @notice Settles any outstanding debt to the callback proxy from this contract's balance.
    function coverDebt() external {
        _coverDebt();
    }
}
