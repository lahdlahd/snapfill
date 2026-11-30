// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {OrderLib} from "./libraries/OrderLib.sol";

/// @title DestinationSettler (Unichain Sepolia)
/// @notice Solvers fill orders here by paying the recipient directly. The settler recomputes the order
///         ID from the full order terms, so a fill can only match an order if every term is honoured.
///         The `Filled` event is what the SNAPFILL reactive contract listens to.
contract DestinationSettler is ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @param orderId Order ID derived from the full order terms.
    /// @param filler Account that paid the recipient on this chain.
    /// @param repaymentAddress Address on the origin chain that receives the locked tokens.
    event Filled(
        bytes32 indexed orderId,
        address indexed filler,
        address repaymentAddress,
        uint256 originChainId,
        address originSettler,
        address recipient,
        uint256 outputAmount
    );

    error WrongDestination();
    error DeadlinePassed();
    error AlreadyFilled();
    error InvalidRepaymentAddress();

    /// @notice orderId => account that filled it.
    mapping(bytes32 => address) public filledBy;

    /// @notice Pays the order's recipient from the caller's balance and records the fill.
    /// @param order Full order terms, exactly as emitted in the origin chain's `Open` event.
    /// @param repaymentAddress Where the solver wants to be repaid on the origin chain.
    function fill(OrderLib.Order calldata order, address repaymentAddress)
        external
        nonReentrant
        returns (bytes32 orderId)
    {
        if (order.destChainId != block.chainid || order.destSettler != address(this)) {
            revert WrongDestination();
        }
        if (block.timestamp > order.fillDeadline) revert DeadlinePassed();
        if (repaymentAddress == address(0)) revert InvalidRepaymentAddress();

        orderId = OrderLib.orderId(order);
        if (filledBy[orderId] != address(0)) revert AlreadyFilled();
        filledBy[orderId] = msg.sender;

        IERC20(order.outputToken).safeTransferFrom(msg.sender, order.recipient, order.outputAmount);

        emit Filled(
            orderId,
            msg.sender,
            repaymentAddress,
            order.originChainId,
            order.originSettler,
            order.recipient,
            order.outputAmount
        );
    }
}
